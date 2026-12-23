import { system, world, type Entity, type Player } from "@minecraft/server";
import type { ProbeConfigs, SmokeClick, SmokeItem, SmokeStats } from "../../../bridge/src/probe-contract.ts";
import { entities } from "../data.js";
import { dispatchEntityInteraction, probeHooks, session } from "../main.js";

declare const PROBE_CONFIG: ProbeConfigs["smoke-corpus"];
const {marker, ticks, player: playerName, clicks = 0} = PROBE_CONFIG;

const send = (...fields: (string | number)[]) => console.warn(marker + fields.join(" "));
const failures = new Map<string, [events: number, lines: number]>(), seen = new Set<string>();
let phase = "startup", ids: ReadonlyMap<string, number> = new Map(), remaining = ticks, interval: number | undefined;
let ended = false, tickTag = false, repeated = false;
// What started and how long runTick took in the window (#1300).
const started = new Set<string>(), startedBy = {startup: 0, load: 0, tick: 0};
const runTicks: number[] = [];
let runStart = 0, maxBranches = 0;
// Functions that first started during the clicks after the window.
let clickStarted: Set<string> | undefined;

const flush = () => {
  for (const [key, [events, lines]] of failures) send("line", key, events, lines);
  failures.clear();
};
const fn = (id: string) => `fn-${ids.get(id) ?? 0}`;

function completedAdvancements(): Set<string> {
  const result = new Set<string>(), state = session?.state.advancements;
  if (!state) return result;
  for (const [holder, progress] of state.progress) for (const id of progress.keys()) {
    if (state.matches(holder, {[id]: true})) result.add(holder + "\n" + id);
  }
  return result;
}

function stats(): SmokeStats {
  const sorted = [...runTicks].sort((a, b) => a - b);
  const at = (q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]! : null;
  startedBy[phase as keyof typeof startedBy] = started.size;
  return {
    functions: ids.size, started: startedBy,
    advancements: {defined: session?.state.advancements.definitions.size ?? 0, completed: completedAdvancements().size},
    runTick: {ticks: sorted.length, median: at(0.5), p95: at(0.95), max: sorted.at(-1) ?? null, over50: sorted.filter(ms => ms > 50).length},
    maxBranches,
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
  flush();
  send("stats", JSON.stringify(stats()));
  const player = playerName === undefined ? undefined : world.getPlayers({name: playerName})[0];
  if (playerName !== undefined) send("inventory", JSON.stringify(player ? {gameMode: player.getGameMode(), items: inventory(player)} : null));
  send("done", ticks - remaining, Number(tickTag), world.getAbsoluteTime());
  if (interval !== undefined) system.clearRun(interval);
  if (player && clicks > 0) clickInteractions(player).catch((error: unknown) => send("click_error", String(error).replace(/\s+/g, "_"))).finally(() => send("click_done"));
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
  functionFailure(id, line, code) {
    if (ended) return;
    const key = [phase, ids.get(id) ?? 0, code].join(" ");
    const count = failures.get(key) ?? [0, 0];
    count[0]++;
    if (line > 0) {
      const location = key + " " + line;
      if (!seen.has(location)) { seen.add(location); count[1]++; }
    }
    failures.set(key, count);
  },
  functionStarted(id) {
    if (!ended) started.add(id);
    else clickStarted?.add(id);
  },
  charged(branches) { if (!ended && phase === "tick") maxBranches = Math.max(maxBranches, branches); },
};

probeHooks.tick = {
  runStart() { runStart = Date.now(); },
  runEnd() { if (!ended) runTicks.push(Date.now() - runStart); },
  committed() {},
};
