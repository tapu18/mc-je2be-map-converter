import { system, world, type Entity, type Player } from "@minecraft/server";
import type { ProbeConfigs, SmokeClick, SmokeItem, SmokeStats, TickStages } from "../../../bridge/src/probe-contract.ts";
import { entities } from "../data.js";
import { dispatchEntityInteraction, probeHooks, RuntimeSession, session } from "../main.js";
import { failureReason } from "./failure-reasons.ts";
import { entitiesShape, tickProfiler } from "./tick-profile.ts";

declare const PROBE_CONFIG: ProbeConfigs["smoke-corpus"];
const {marker, ticks, player: playerName, clicks = 0, profile} = PROBE_CONFIG;
// A profile measures instead of the stage timing below (#1443).
const profiler = profile && tickProfiler(profile, ticks);

const send = (...fields: (string | number)[]) => console.warn(marker + fields.join(" "));
type FailureCounts = Map<string, [events: number, lines: number]>;
// By function and code, and by code and reason (#1283).
const failures: FailureCounts = new Map(), reasons: FailureCounts = new Map(), seen = new Set<string>();
let phase = "startup", ids: ReadonlyMap<string, number> = new Map(), remaining = ticks, interval: number | undefined;
let ended = false, tickTag = false, repeated = false;
// What started and how long runTick took in the window (#1300).
const started = new Set<string>(), startedBy = {startup: 0, load: 0, tick: 0};
const runTicks: number[] = [], committedTicks: number[] = [];
let runStart = 0, maxBranches = 0;
// Real time and game ticks of the window, for its TPS (#1313).
let windowStart: {ms: number; tick: number} | undefined, windowEnd: {ms: number; tick: number} | undefined;
// Functions that first started during the clicks after the window.
let clickStarted: Set<string> | undefined;

const flush = () => {
  for (const [event, counts] of [["line", failures], ["reason", reasons]] as const) {
    for (const [key, [events, lines]] of counts) send(event, key, events, lines);
    counts.clear();
  }
};
/** Count one failure, and its line the first time. `line` is 0 for a function that failed as a whole. */
function count(counts: FailureCounts, key: string, fn: number, line: number): void {
  const entry = counts.get(key) ?? [0, 0];
  entry[0]++;
  const location = `${key} ${fn} ${line}`;
  if (line > 0 && !seen.has(location)) { seen.add(location); entry[1]++; }
  counts.set(key, entry);
}
const fn = (id: string) => `fn-${ids.get(id) ?? 0}`;

function completedAdvancements(): Set<string> {
  const result = new Set<string>(), state = session?.state.advancements;
  if (!state) return result;
  for (const [holder, progress] of state.progress) for (const id of progress.keys()) {
    if (state.matches(holder, {[id]: true})) result.add(holder + "\n" + id);
  }
  return result;
}

function tickTimes(times: readonly number[]): SmokeStats["runTick"] {
  const sorted = [...times].sort((a, b) => a - b);
  const at = (q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]! : null;
  return {ticks: sorted.length, median: at(0.5), p95: at(0.95), max: sorted.at(-1) ?? null, over50: sorted.filter(ms => ms > 50).length};
}

function stats(): SmokeStats {
  startedBy[phase as keyof typeof startedBy] = started.size;
  return {
    functions: ids.size, started: startedBy,
    advancements: {defined: session?.state.advancements.definitions.size ?? 0, completed: completedAdvancements().size},
    runTick: tickTimes(runTicks),
    withCommit: tickTimes(committedTicks),
    maxBranches,
    ...(windowStart && windowEnd && {window: {ms: windowEnd.ms - windowStart.ms, ticks: windowEnd.tick - windowStart.tick}}),
    stages: {...stages},
    hostByFunction: {...hostByFunction},
    blockNbtBlocks: {sum: nbtBlocksSum, max: nbtBlocksMax},
  };
}

function inventory(player: Player): SmokeItem[] {
  const container = player.getComponent("minecraft:inventory")?.container;
  const items: SmokeItem[] = [];
  for (let slot = 0; slot < (container?.size ?? 0); slot++) {
    const stack = container!.getItem(slot);
    if (!stack) continue;
    items.push({slot, item: stack.typeId, amount: stack.amount, canDestroy: stack.getCanDestroy().length,
      canPlaceOn: stack.getCanPlaceOn().length, named: stack.nameTag !== undefined, lore: stack.getLore().length > 0});
  }
  return items;
}

function close() {
  ended = true;
  windowEnd = {ms: Date.now(), tick: system.currentTick};
  flush();
  send("stats", JSON.stringify(stats()));
  const player = playerName === undefined ? undefined : world.getPlayers({name: playerName})[0];
  if (playerName !== undefined) send("inventory", JSON.stringify(player ? {gameMode: player.getGameMode(), items: inventory(player)} : null));
  send("done", ticks - remaining, Number(tickTag), world.getAbsoluteTime());
  if (interval !== undefined) system.clearRun(interval);
  if (player && clicks > 0) clickInteractions(player).catch((error: unknown) => send("click_error", String(error).replace(/\s+/g, "_"))).finally(() => send("click_done"));
  // In pieces, so that no console line gets too long, and without spaces, which a line can lose at its ends.
  profiler?.finish().then(result => { for (const piece of JSON.stringify(result).replaceAll(" ", "\\u0020").match(/.{1,4000}/gs) ?? []) send("profile", piece); },
    (error: unknown) => send("profile_error", String(error).replace(/\s+/g, "_"))).finally(() => send("profile_done"));
}

const bare = (dimension: string) => dimension.replace(/^minecraft:/, "");
const changed = (before: Set<string>) => [...completedAdvancements()].filter(key => !before.has(key));

/**
 * Move the player onto each converted interaction and right-click it once until a reward function starts. Interactions
 * with a tag that a right-click advancement names go first, then the nearest.
 * The GameTest click comes first; when it changes no advancement, the click is injected into the event's handler, as
 * the server tests do (#409/#732).
 */
async function clickInteractions(player: Player): Promise<void> {
  const origin = player.location, dimension = player.dimension;
  // Conditions of right-click advancements. An interaction whose tag they name comes first.
  const conditions = [...session?.state.advancements.definitions.values() ?? []].flatMap(definition => Object.values(definition.triggers ?? {}))
    .filter(p => "trigger" in p && p.trigger === "player_interacted_with_entity").map(p => JSON.stringify(p));
  const candidates = entities.filter(entry => entry.type === "je2be:interaction" && bare(entry.dimension) === bare(dimension.id))
    .map(entry => ({entry, named: entry.tags.some(tag => conditions.some(text => text.includes(tag))),
      distance: Math.hypot(entry.pos.x - origin.x, entry.pos.y - origin.y, entry.pos.z - origin.z)}))
    .sort((a, b) => Number(b.named) - Number(a.named) || a.distance - b.distance);
  send("click_candidates", candidates.length, candidates.filter(c => c.named).length);
  const clicked = clickStarted = new Set<string>();
  for (const [index, {entry, named, distance}] of candidates.slice(0, clicks).entries()) {
    const click: SmokeClick = {candidate: index, named, distance: Math.round(distance), found: false, via: null, completed: 0, rewards: [], rewardsStarted: [], started: 0};
    try {
      player.teleport(entry.pos, {dimension});
      let target: Entity | undefined;
      for (let wait = 0; wait < 100 && !target; wait++) {
        await system.waitTicks(1);
        target = dimension.getEntities({type: "je2be:interaction", location: entry.pos, maxDistance: 0.5, closest: 1})[0];
      }
      click.found = !!target;
      if (target && session) {
        // Pass the interaction's tick, so the player stands still.
        await system.waitTicks(2);
        const before = completedAdvancements();
        clicked.clear();
        dimension.runCommand(`scriptevent je2be:smoke_sim ${JSON.stringify({name: playerName, id: target.id})}`);
        await system.waitTicks(3);
        let fresh = changed(before);
        if (fresh.length) click.via = "gametest";
        else if (target.isValid) {
          dispatchEntityInteraction(session, player, target);
          await system.waitTicks(2);
          fresh = changed(before);
          if (fresh.length) click.via = "injected";
        }
        const rewards = [...new Set(fresh.map(key => session!.state.advancements.definitions.get(key.split("\n")[1]!)?.reward).filter(id => id !== undefined))];
        click.completed = fresh.length;
        click.rewards = rewards.map(fn);
        click.rewardsStarted = rewards.filter(id => clicked.has(id)).map(fn);
        click.started = [...clicked].filter(id => !started.has(id)).length;
        click.inventory = inventory(player);
      }
    } catch (error) { click.error = String(error); }
    send("click", JSON.stringify(click));
    if (click.rewardsStarted.length) break;
  }
}

probeHooks.smoke = {
  functions(names) { ids = new Map([...names].sort().map((name, i) => [name, i + 1])); },
  phase(next) {
    if (ended) return;
    if (next === "init_failed" || next === "tick_stopped") {
      send(next, phase);
      if (next === "init_failed") close();
      return;
    }
    startedBy[phase as keyof typeof startedBy] = started.size;
    phase = next;
    send(next);
    if (next === "tick") {
      windowStart = {ms: Date.now(), tick: system.currentTick};
      // The runtime starts its interval first.
      interval = system.runInterval(() => {
        if (--remaining === 0) close();
        else if (remaining % 20 === 0) flush();
      }, 1);
    }
  },
  tickTag() { if (!ended) tickTag = true; },
  repeat() { if (!ended && !repeated) { send("repeat"); repeated = true; } },
  // The runtime classifies the failure (packages/runtime-host/src/diagnostics.ts).
  functionFailure(id, line, code, error) {
    if (ended) return;
    const number = ids.get(id) ?? 0;
    count(failures, `${phase} ${number} ${code}`, number, line);
    count(reasons, `${phase} ${code} ${failureReason(code, error)}`, number, line);
  },
  functionStarted(id) {
    if (!ended) started.add(id);
    else clickStarted?.add(id);
  },
  charged(branches) { if (!ended && phase === "tick") maxBranches = Math.max(maxBranches, branches); },
};

// Stage timing of runTick in the window (#1313), as runtime-probe (#770): inclusive Date.now() time and calls, summed over
// the window and keyed by the call path. Host operations through state.host are timed too, as "host:<operation>", and a
// native delegate as "host:runNative:<command>". Only calls inside runTick count.
const stages: TickStages = {};
const path: string[] = [];
let inTick = false;
function timed<A extends unknown[], R>(name: string | ((...args: A) => string), original: (...args: A) => R) {
  return function (this: unknown, ...args: A): R {
    if (!inTick) return original.apply(this, args);
    path.push(typeof name === "string" ? name : name(...args));
    const key = path.join(">");
    const start = Date.now();
    try { return original.apply(this, args); }
    finally {
      const entry = stages[key] ??= [0, 0];
      entry[0] += Date.now() - start; entry[1]++;
      path.pop();
    }
  };
}
const methods = RuntimeSession.prototype;
if (!profiler) {
  methods.recordScoreTick = timed("recordScoreTick", methods.recordScoreTick);
  methods.syncScores = timed("syncScores", methods.syncScores);
  methods.runQueuedChains = timed("runQueuedChains", methods.runQueuedChains);
  methods.execute = timed("execute", methods.execute);
  methods.executeNativeNow = timed("executeNativeNow", methods.executeNativeNow);
  methods["executeWritable"] = timed("executeWritable", methods["executeWritable"]);
}

// The same host operations by the function line that called them ("fn-<n> <operation>"), so a cost can be traced to a
// function by its probe number. The entity hint is reduced to its shape: "entities[players]", "entities[tags]" or "entities".
// The function is state.executing at the call, so a callback reported after the line (functionFailure) may name another.
const hostByFunction: TickStages = {};
// Distinct blocks readBlockNbt read in one tick, to tell repeated reads of the same container from reads of many (#1313).
const nbtBlocks = new Set<string>();
let nbtBlocksSum = 0, nbtBlocksMax = 0;
function hostKey(name: string, args: unknown[]): string {
  if (name === "readBlockNbt") nbtBlocks.add(`${String(args[0])} ${(args[1] as number[]).join(" ")}`);
  const origin = session?.state.executing, at = origin ? fn(origin.function) : "-";
  if (name !== "entities") return `${at} ${name}`;
  return `${at} ${entitiesShape(args[0] as Parameters<typeof entitiesShape>[0])}`;
}

let hostTimed = false, hostDepth = 0;
function timeHost(): void {
  const host = session?.state.host as unknown as Record<string, unknown> | undefined;
  if (hostTimed || !host) return;
  hostTimed = true;
  for (const [name, operation] of Object.entries(host)) {
    if (typeof operation !== "function") continue;
    const run = (...args: unknown[]) => {
      // Only the outermost host operation, so a nested one is not counted twice.
      if (!inTick || hostDepth) return (operation as (...args: unknown[]) => unknown).apply(host, args);
      const key = hostKey(name, args), start = Date.now();
      hostDepth++;
      try { return (operation as (...args: unknown[]) => unknown).apply(host, args); }
      finally {
        hostDepth--;
        const entry = hostByFunction[key] ??= [0, 0];
        entry[0] += Date.now() - start; entry[1]++;
      }
    };
    host[name] = name === "runNative"
      ? timed((command: unknown) => `host:runNative:${(command as {name?: string} | undefined)?.name ?? "?"}`, run)
      : timed(`host:${name}`, run);
  }
}

probeHooks.tick = {
  runStart() {
    if (!profiler) timeHost();
    runStart = Date.now();
    inTick = !ended;
    if (inTick) profiler?.start(runStart);
  },
  runEnd() {
    if (inTick) profiler?.end();
    inTick = false;
    if (!ended) runTicks.push(Date.now() - runStart);
    if (!ended) { nbtBlocksSum += nbtBlocks.size; nbtBlocksMax = Math.max(nbtBlocksMax, nbtBlocks.size); }
    nbtBlocks.clear();
  },
  committed() { if (!ended) committedTicks.push(Date.now() - runStart); },
};
