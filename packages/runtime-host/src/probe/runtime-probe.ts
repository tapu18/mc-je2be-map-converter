// 生成した je2be_init パックの中で、ランタイムの動的プロパティ・storage・tick の計測値を読み書きする。
// 動的プロパティはパックごとに分かれるため、検証パックからは読めない。
import { system, world } from "@minecraft/server";
import type { ProbeConfigs, ProbeRequest, TickLines, TickSample, TickStages } from "../../../bridge/src/probe-contract.ts";
import { dispatchEntityInteraction, probeHooks, RuntimeSession, session } from "../main.js";
import { encodeNbt } from "./snapshot.ts";

declare const PROBE_CONFIG: ProbeConfigs["runtime-probe"];
const {sampleLimit, lines: minInstructions, budget} = PROBE_CONFIG;
const timeLines = minInstructions !== undefined;

// Time each tick's runTick and the rest up to the state commit (#733).
const samples: TickSample[] = [];
let inTick = false, tickStart = 0, tickRun = 0;
let instructions = 0, branches = 0, maxBranches = 0;
probeHooks.tick = {
  runStart() {
    session!.state.host!.executionCharged ??= (ran, fanned) => {
      instructions += ran; branches += fanned; maxBranches = Math.max(maxBranches, fanned);
    };
    if (timeLines) { watchLines(); part = "session"; line = "-"; }
    tickStart = lineMark = Date.now(); inTick = true;
  },
  runEnd() { if (timeLines) markLine(); inTick = false; tickRun = Date.now(); },
  committed() {
    samples.push([tickStart, tickRun - tickStart, Date.now() - tickRun, instructions, branches, maxBranches]);
    if (timeLines && instructions >= minInstructions) for (const [key, [ms, calls]] of Object.entries(tickLines)) {
      const total = lines[key] ??= [0, 0];
      total[0] += ms; total[1] += calls;
    }
    tickLines = {};
    instructions = branches = maxBranches = 0;
    // Keep the newest samples only, so an uncollected run cannot grow without bound.
    if (samples.length > sampleLimit) samples.shift();
  },
};

// Stage timing of runTick (#770): inclusive Date.now() time and calls of session methods inside the timed tick, keyed by
// the call path of the timed methods ("runQueuedChains>execute>syncScores"). Calls outside runTick are not counted.
const stages: TickStages = {};
const path: string[] = [];
function timed<A extends unknown[], R>(name: string, original: (this: RuntimeSession, ...args: A) => R) {
  return function (this: RuntimeSession, ...args: A): R {
    if (!inTick) return original.apply(this, args);
    path.push(name);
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
methods.recordScoreTick = timed("recordScoreTick", methods.recordScoreTick);
methods.syncScores = timed("syncScores", methods.syncScores);
methods.runQueuedChains = timed("runQueuedChains", methods.runQueuedChains);
methods.execute = timed("execute", methods.execute);
if (budget) {
  const {execute} = methods;
  methods.execute = function (ir, context, chainCommands, limits) {
    return execute.call(this, ir, context, chainCommands, inTick ? {budget, ...limits} : limits);
  };
}
methods.executeNativeNow = timed("executeNativeNow", methods.executeNativeNow);
// Element access reaches the private method and is still checked: a renamed method fails the type check.
methods["executeWritable"] = timed("executeWritable", methods["executeWritable"]);

// Exclusive timing by function line and part (#1242): the time since the last mark goes to the part running until now, so
// the parts add up to runTick. Parts: "core" (interpretation), "host:<operation>", "project" (scores written to BE before a
// native command) and "session" (outside the lines: score sync, the copy of the scores and the last projection). A plain line without `execute` counts for its caller.
const lines: TickLines = {};
let tickLines: TickLines = {};
const parts: string[] = [];
let part = "session", lineMark = 0, line = "-", watched: RuntimeSession | undefined;
function entryOf(name: string): [number, number] { return tickLines[`${line} ${name}`] ??= [0, 0]; }
function markLine(): void {
  const now = Date.now();
  if (now !== lineMark) entryOf(part)[0] += now - lineMark;
  lineMark = now;
}
function inPart<R>(name: string, run: () => R): R {
  if (!inTick) return run();
  markLine();
  parts.push(part);
  part = name;
  entryOf(name)[1]++;
  try { return run(); }
  finally { markLine(); part = parts.pop()!; }
}
function watchLines(): void {
  if (watched === session || !session) return;
  watched = session;
  const {state} = session, host = state.host as unknown as Record<string, unknown>;
  for (const [name, operation] of Object.entries(host)) {
    if (typeof operation !== "function" || name === "executionCharged") continue;
    const run = operation as (...args: unknown[]) => unknown;
    host[name] = (...args: unknown[]) => inPart(name === "runNative" ? `host:runNative:${(args[0] as {name: string}).name}` : `host:${name}`, () => run.apply(host, args));
  }
  let executing = state.executing;
  Object.defineProperty(state, "executing", {configurable: true, get: () => executing, set(next: typeof executing) {
    if (inTick) markLine();
    executing = next;
    line = next ? `${next.function}:${next.line}` : "-";
  }});
  // executeWritable assigns the object that it then reads beforeNative from.
  type Writing = {beforeNative: (...args: unknown[]) => unknown} | undefined;
  let writing: Writing;
  Object.defineProperty(session, "writing", {configurable: true, get: () => writing, set(next: Writing) {
    if (next && next !== writing && !wrapped.has(next)) {
      const {beforeNative} = next;
      wrapped.add(next);
      next.beforeNative = (...args) => inPart("project", () => beforeNative(...args));
    }
    // Leaving executeWritable: the last projection follows.
    if (inTick) { markLine(); part = next ? "core" : "session"; }
    writing = next;
  }});
}
const wrapped = new WeakSet<object>();

/** Read marker and fragments in one synchronous callback: a tick can reclaim the old index. */
function stateIndex(): unknown {
  const marker = JSON.parse(String(world.getDynamicProperty("je2be:state:commit"))) as {version: number; generation: number; chunks: number};
  if (marker.version === 1) return marker;
  let encoded = "";
  for (let i = 0; i < marker.chunks; i++) {
    const part = world.getDynamicProperty("je2be:state:index:" + marker.generation + ":" + i);
    if (typeof part !== "string") throw Error("missing index fragment");
    encoded += part;
  }
  return JSON.parse(encoded);
}

/**
 * #409/#732: GameTest's right-click omits playerInteractWithEntity (#490). Inject the attributed click
 * into the same production boundary the event uses; normal-client delivery stays with #421.
 */
function interact(name: string, tag: string): void {
  if (!session) throw Error("runtime not initialized");
  const player = world.getPlayers({name})[0];
  if (!player) throw Error("unknown player " + name);
  const found = player.dimension.getEntities({tags: [tag]});
  if (found.length !== 1) throw Error("expected one entity tagged " + tag + ", found " + found.length);
  dispatchEntityInteraction(session, player, found[0]!);
}

function takeTickCost(take: number) {
  const taken = samples.splice(0, take), done = samples.length === 0;
  const result = {samples: taken, remaining: samples.length, stages: done ? {...stages} : {}, ...(done && timeLines && {lines: {...lines}}),
    propertyBytes: world.getDynamicPropertyTotalByteCount(), propertyKeys: world.getDynamicPropertyIds().length};
  if (done) for (const table of [stages, lines]) for (const key of Object.keys(table)) delete table[key];
  return result;
}

function answer(req: ProbeRequest): unknown {
  switch (req.op) {
    case "get": return req.keys.map(key => world.getDynamicProperty(key) ?? null);
    case "stateIndex": return stateIndex();
    case "storage": {
      // The runtime's in-memory storage between ticks. A missing ID stays null instead of an empty compound.
      if (!session) throw Error("runtime not initialized");
      const {values} = session.state.storage;
      return Object.fromEntries(req.ids.map(id => [id, values.get(id) ?? null]));
    }
    case "interact": return interact(req.name, req.tag);
    case "tickCost": return takeTickCost(req.take);
    case "set": for (const [key, value] of req.entries) world.setDynamicProperty(key, value ?? undefined); return;
    case "put": return world.setDynamicProperty(req.key, req.char.repeat(req.length));
    case "keys": return world.getDynamicPropertyIds().filter(key => key.startsWith(req.prefix)).sort();
    case "bytes": return world.getDynamicPropertyTotalByteCount();
    case "fill": {
      const value = req.char.repeat(req.length);
      for (let i = req.from; i < req.to; i++) world.setDynamicProperty("probe:fill:" + i, value);
      return world.getDynamicPropertyTotalByteCount();
    }
    case "check": {
      let bad = 0;
      for (let i = req.from; i < req.to; i++) {
        const value = world.getDynamicProperty("probe:fill:" + i);
        if (typeof value !== "string" || value.length !== req.length) bad++;
      }
      return bad;
    }
    default: throw Error("unknown op " + (req satisfies never as {op: string}).op);
  }
}

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:probe") return;
  const req = JSON.parse(event.message) as ProbeRequest;
  const reply = (body: object) => console.warn("JE2BE_PROBE " + JSON.stringify({id: req.id, ...body}, encodeNbt));
  try { reply({ok: true, result: answer(req)}); }
  catch (error) { reply({ok: false, error: String(error)}); }
});
