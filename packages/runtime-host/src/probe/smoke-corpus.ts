import { GameMode, system, world, type Entity, type Player } from "@minecraft/server";
import type { ActionResult, PlayerAction, ProbeConfigs, SmokeClick, SmokeItem, SmokeStats, TickStages } from "../../../bridge/src/probe-contract.ts";
import { entities } from "../data.js";
import { dispatchEntityInteraction, probeHooks, RuntimeSession, session } from "../main.js";
import { failureReason } from "./failure-reasons.ts";
import { entitiesShape, tickProfiler } from "./tick-profile.ts";

declare const PROBE_CONFIG: ProbeConfigs["smoke-corpus"];
const {marker, ticks, player: playerName, clicks = 0, actions = [], profile} = PROBE_CONFIG;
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
// The runtime stopped, also after the window, and the action being watched (#1520).
let stopped = false;
let watching: {times: number[]; started: Set<string>; lines: Map<string, Set<string>>} | undefined;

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
  if (playerName !== undefined && actions.length) runActions(player).catch((error: unknown) => send("action_error", String(error).replace(/\s+/g, "_"))).finally(() => send("action_done"));
  // In pieces, so that no console line gets too long, and without spaces, which a line can lose at its ends.
  profiler?.finish().then(result => { for (const piece of JSON.stringify(result).replaceAll(" ", "\\u0020").match(/.{1,4000}/gs) ?? []) send("profile", piece); },
    (error: unknown) => send("profile_error", String(error).replace(/\s+/g, "_"))).finally(() => send("profile_done"));
}

const bare = (dimension: string) => dimension.replace(/^minecraft:/, "");
const changed = (before: Set<string>) => [...completedAdvancements()].filter(key => !before.has(key));

/**
 * The GameTest click comes first; when it changes no advancement, the click is injected into the event's handler, as
 * the server tests do (#409/#732).
 */
async function rightClick(player: Player, target: Entity): Promise<{via: SmokeClick["via"]; fresh: string[]}> {
  const before = completedAdvancements();
  player.dimension.runCommand(`scriptevent je2be:smoke_sim ${JSON.stringify({name: playerName, id: target.id})}`);
  await system.waitTicks(3);
  let fresh = changed(before);
  if (fresh.length) return {via: "gametest", fresh};
  if (!session || !target.isValid) return {via: null, fresh};
  // As the event's handler does: a reward over a budget stops the runtime.
  try { dispatchEntityInteraction(session, player, target); } catch (error) { session.halt(); throw error; }
  await system.waitTicks(2);
  fresh = changed(before);
  return {via: fresh.length ? "injected" : null, fresh};
}

type Position = readonly [number, number, number];
const vector = ([x, y, z]: Position) => ({x, y, z});
const halted = () => stopped || session?.isConsistent === false;

/** The block, or undefined while its chunk is not loaded. */
function blockAt(player: Player, at: Position) {
  try { return player.dimension.getBlock(vector(at)); } catch { return undefined; }
}

/** Ask the simulated player's pack for an input. */
async function simulate(request: object): Promise<void> {
  let answer: {ok: boolean; error?: string} | undefined;
  const handler = system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
    if (id === "je2be:smoke_sim_done") answer = JSON.parse(message) as typeof answer;
  });
  try {
    system.sendScriptEvent("je2be:smoke_sim", JSON.stringify(request));
    for (let wait = 0; wait < 20 && !answer; wait++) await system.waitTicks(1);
  } finally { system.afterEvents.scriptEventReceive.unsubscribe(handler); }
  if (!answer?.ok) throw Error(answer ? answer.error ?? "the game refused the input" : "the simulated player did not answer");
}

/** A real player cannot reach farther, and GameTest does not check it. */
const reach = 7;
function checkReach(player: Player, at: Position): void {
  const head = player.getHeadLocation(), distance = Math.hypot(at[0] - head.x, at[1] - head.y, at[2] - head.z);
  if (distance > reach) throw Error(`too far: ${distance.toFixed(1)} blocks`);
}

/** What the work's own state is now, to compare with an `expect`. */
function observed(player: Player, action: Extract<PlayerAction, {do: "expect"}>): string | number {
  if ("block" in action) return blockAt(player, action.at)?.typeId ?? "unloaded";
  const root = session?.state.storage.get(action.storage)?.value;
  const value = root instanceof Map ? (root as ReadonlyMap<string, {value: unknown}>).get(action.key)?.value : undefined;
  return typeof value === "number" || typeof value === "string" ? value : value === undefined ? "nothing" : "not a number or a string";
}

async function perform(player: Player, action: PlayerAction): Promise<void> {
  if (action.do === "wait") return;
  if (action.do === "jump") return simulate({op: "jump"});
  if (action.do === "expect") {
    const wanted = "block" in action ? action.block : action.value;
    for (let tick = 0; tick < action.ticks && !halted(); tick++) {
      if (observed(player, action) === wanted) return;
      await system.waitTicks(1);
    }
    const last = observed(player, action);
    if (last !== wanted) throw Error(`expected ${wanted}, found ${last}`);
    return;
  }
  if (action.do === "hold") {
    const container = player.getComponent("minecraft:inventory")?.container;
    for (let slot = 0; slot < 9; slot++) if (container?.getItem(slot)?.typeId === action.item) { player.selectedSlotIndex = slot; return; }
    throw Error(`not in the hotbar: ${action.item}`);
  }
  if (action.do === "move") {
    player.teleport(vector(action.to), action.dimension && {dimension: world.getDimension(action.dimension)});
    for (let wait = 0; wait < 200; wait++) {
      await system.waitTicks(1);
      if (!blockAt(player, action.to)) continue;
      if (!action.land) return;
      // Long enough to fall more than a step when nothing is there.
      await system.waitTicks(10);
      const {x, y, z} = player.location;
      if (!player.isOnGround || Math.hypot(x - action.to[0], z - action.to[2]) > 0.5 || Math.abs(y - action.to[1]) > 0.6) throw Error("the player does not stand there");
      return;
    }
    throw Error("the destination did not load");
  }
  const {at} = action;
  if (action.do === "press") {
    const type = blockAt(player, at)?.typeId;
    if (!type || !/_button$|:lever$/.test(type)) throw Error(`not a button or a lever: ${type ?? "unloaded"}`);
    checkReach(player, [at[0] + 0.5, at[1] + 0.5, at[2] + 0.5]);
    return simulate({op: "press", block: vector(at)});
  }
  if (action.do === "break") {
    const type = blockAt(player, at)?.typeId;
    if (!type || type === "minecraft:air") throw Error(`nothing to break: ${type ?? "unloaded"}`);
    checkReach(player, [at[0] + 0.5, at[1] + 0.5, at[2] + 0.5]);
    const held = player.getComponent("minecraft:inventory")?.container?.getItem(player.selectedSlotIndex);
    if (player.getGameMode() === GameMode.Adventure && !held?.getCanDestroy().some(id => bare(id) === bare(type))) {
      throw Error(`${held?.typeId ?? "an empty hand"} cannot break ${type} in Adventure`);
    }
    await simulate({op: "break", block: vector(at)});
    for (let tick = 0; tick < 100 && !halted(); tick++) {
      if (blockAt(player, at)?.typeId !== type) return;
      await system.waitTicks(1);
    }
    if (halted()) return;
    await simulate({op: "stop_breaking"});
    throw Error(`the block did not break: ${type}`);
  }
  if (action.do === "stand") {
    const type = blockAt(player, at)?.typeId, from = player.location;
    if (!type?.endsWith("_pressure_plate")) throw Error(`not a pressure plate: ${type ?? "unloaded"}`);
    player.teleport({x: at[0] + 0.5, y: at[1], z: at[2] + 0.5});
    let pressed = false;
    for (let tick = 0; tick < action.hold && !halted(); tick++) {
      await system.waitTicks(1);
      const block = blockAt(player, at);
      // A function that the plate runs can replace it.
      pressed ||= !!block && (block.typeId !== type || Number(block.permutation.getAllStates().redstone_signal ?? 0) > 0);
    }
    // The plate may have moved the player away.
    const {x, y, z} = player.location;
    if (Math.abs(x - at[0] - 0.5) < 1 && Math.abs(y - at[1]) < 1.5 && Math.abs(z - at[2] - 0.5) < 1) player.teleport(from);
    if (!pressed && !halted()) throw Error("the pressure plate was not pressed");
    return;
  }
  const target = player.dimension.getEntities({type: "je2be:interaction", location: vector(at), maxDistance: 1, closest: 1})[0];
  if (!target) throw Error("no interaction entity within 1 block");
  checkReach(player, at);
  if (action.do === "left_click") return simulate({op: "attack", id: target.id});
  await rightClick(player, target);
}

/** Do the work's operations in order and report each one, until the runtime stops (#1520). */
async function runActions(player: Player | undefined): Promise<void> {
  for (const [index, action] of actions.entries()) {
    if (halted()) return;
    const watch = watching = {times: [] as number[], started: new Set<string>(), lines: new Map<string, Set<string>>()};
    let error: string | undefined;
    try {
      if (!player?.isValid) throw Error("the simulated player is not in the world");
      if (player.getComponent("minecraft:health")?.currentValue === 0) throw Error("the simulated player is dead");
      await perform(player, action);
    } catch (e) { error = String(e); }
    for (let tick = 0; tick < action.ticks && !halted(); tick++) await system.waitTicks(1);
    // A launch outside a tick only halts the session; the next tick reports the stop.
    if (halted()) await system.waitTicks(2);
    const times = tickTimes(watch.times), at = player?.isValid ? player.location : undefined;
    const result: ActionResult = {index, done: error === undefined, ...(error !== undefined && {error}), stopped: halted(),
      runTick: {ticks: times.ticks, max: times.max, over50: times.over50}, started: watch.started.size,
      failedLines: Object.fromEntries([...watch.lines].map(([code, lines]) => [code, lines.size])),
      ...(at && {position: [at.x, at.y, at.z].map(v => Math.round(v * 100) / 100) as [number, number, number]})};
    send("action", JSON.stringify(result));
  }
}

/**
 * Move the player onto each converted interaction and right-click it once until a reward function starts. Interactions
 * with a tag that a right-click advancement names go first, then the nearest.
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
        clicked.clear();
        const {via, fresh} = await rightClick(player, target);
        click.via = via;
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
    if (next === "tick_stopped") stopped = true;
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
    const number = ids.get(id) ?? 0;
    if (ended) {
      const key = `tick ${number} ${code} ${number} ${line}`;
      if (!watching || line <= 0 || seen.has(key)) return;
      seen.add(key);
      const kind = `${code} ${failureReason(code, error)}`;
      watching.lines.set(kind, (watching.lines.get(kind) ?? new Set<string>()).add(key));
      return;
    }
    count(failures, `${phase} ${number} ${code}`, number, line);
    count(reasons, `${phase} ${code} ${failureReason(code, error)}`, number, line);
  },
  functionStarted(id) {
    if (!ended) started.add(id);
    else {
      clickStarted?.add(id);
      if (watching && !started.has(id)) { started.add(id); watching.started.add(id); }
    }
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
    else watching?.times.push(Date.now() - runStart);
    if (!ended) { nbtBlocksSum += nbtBlocks.size; nbtBlocksMax = Math.max(nbtBlocksMax, nbtBlocks.size); }
    nbtBlocks.clear();
  },
  committed() { if (!ended) committedTicks.push(Date.now() - runStart); },
};
