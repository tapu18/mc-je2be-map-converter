// 実機テスト用：生成した je2be_init パックに、ランタイムの動的プロパティを読み書きするプローブを足す。
// 動的プロパティはパックごとに分かれるため、検証パックからは読めない。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { nbtToPlain, type NbtTag } from "@je2be/core";
import type { BedrockServer } from "./bedrock.ts";

/** Session methods timed per stage inside runTick (#770). */
const STAGE_METHODS = ["recordScoreTick", "syncScores", "runQueuedChains", "execute", "executeNativeNow", "executeWritable"];

const PROBE = `import { session, dispatchEntityInteraction, RuntimeSession } from "./main.js";
import { world, system } from "@minecraft/server";
// Stage timing of runTick (#770): inclusive Date.now() time and calls of session methods inside the timed tick, keyed by
// the call path of the timed methods ("runQueuedChains>execute>syncScores"). Calls outside runTick are not counted.
const stages = globalThis.__je2beTickStages ??= {};
const path = [];
for (const name of ${JSON.stringify(STAGE_METHODS)}) {
  const original = RuntimeSession.prototype[name];
  if (typeof original !== "function") throw Error("stage method missing: " + name);
  RuntimeSession.prototype[name] = function (...args) {
    if (!globalThis.__je2beInTick) return original.apply(this, args);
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
// NBT holds Maps, bigints and typed arrays. Keep them distinguishable for nbtToPlain on the Node side.
const encode = (_key, value) => value instanceof Map ? {entries: [...value]}
  : typeof value === "bigint" ? String(value)
  : ArrayBuffer.isView(value) ? Array.from(value, v => typeof v === "bigint" ? String(v) : v) : value;
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:probe") return;
  const req = JSON.parse(event.message);
  const reply = body => console.warn("JE2BE_PROBE " + JSON.stringify({id: req.id, ...body}, encode));
  try {
    let result;
    if (req.op === "get") result = req.keys.map(key => world.getDynamicProperty(key) ?? null);
    else if (req.op === "stateIndex") {
      // Read marker and fragments in one synchronous callback: a tick can reclaim the old index.
      const marker = JSON.parse(world.getDynamicProperty("je2be:state:commit"));
      if (marker.version === 1) result = marker;
      else {
        let encoded = "";
        for (let i = 0; i < marker.chunks; i++) {
          const part = world.getDynamicProperty("je2be:state:index:" + marker.generation + ":" + i);
          if (typeof part !== "string") throw Error("missing index fragment");
          encoded += part;
        }
        result = JSON.parse(encoded);
      }
    }
    else if (req.op === "storage") {
      // The runtime's in-memory storage between ticks. A missing ID stays null instead of an empty compound.
      if (!session) throw Error("runtime not initialized");
      result = Object.fromEntries(req.ids.map(id => [id, session.state.storage.values.get(id) ?? null]));
    }
    else if (req.op === "interact") {
      // #409/#732: GameTest's right-click omits playerInteractWithEntity (#490). Inject the attributed click
      // into the same production boundary the event uses; normal-client delivery stays with #421.
      if (!session) throw Error("runtime not initialized");
      const player = world.getPlayers({name: req.name})[0];
      if (!player) throw Error("unknown player " + req.name);
      const found = player.dimension.getEntities({tags: [req.tag]});
      if (found.length !== 1) throw Error("expected one entity tagged " + req.tag + ", found " + found.length);
      dispatchEntityInteraction(session, player, found[0]);
    }
    else if (req.op === "tickCost") {
      // Samples from the timed tick loop (addRuntimeProbe): [start ms, runTick ms, commitState ms].
      const samples = globalThis.__je2beTickCost ?? [];
      const taken = samples.splice(0, req.take);
      result = {samples: taken, remaining: samples.length, stages: samples.length ? {} : Object.fromEntries(Object.entries(stages)),
        propertyBytes: world.getDynamicPropertyTotalByteCount(), propertyKeys: world.getDynamicPropertyIds().length};
    }
    else if (req.op === "set") { for (const [key, value] of req.entries) world.setDynamicProperty(key, value ?? undefined); }
    else if (req.op === "put") world.setDynamicProperty(req.key, req.char.repeat(req.length));
    else if (req.op === "keys") result = world.getDynamicPropertyIds().filter(key => key.startsWith(req.prefix)).sort();
    else if (req.op === "bytes") result = world.getDynamicPropertyTotalByteCount();
    else if (req.op === "fill") {
      const value = req.char.repeat(req.length);
      for (let i = req.from; i < req.to; i++) world.setDynamicProperty("probe:fill:" + i, value);
      result = world.getDynamicPropertyTotalByteCount();
    } else if (req.op === "check") {
      let bad = 0;
      for (let i = req.from; i < req.to; i++) if (world.getDynamicProperty("probe:fill:" + i)?.length !== req.length) bad++;
      result = bad;
    } else throw Error("unknown op " + req.op);
    if (req.op === "tickCost" && !result.remaining) for (const key of Object.keys(stages)) delete stages[key];
    reply({ok: true, result});
  } catch (error) { reply({ok: false, error: String(error)}); }
});
`;

const TICK_BODY = /(runTick\(runtime, timeExpired, tickTag\);)([^}]*?)(commit\(\);)/g;
/** Keep the newest samples only, so an uncollected run cannot grow without bound. */
const TICK_SAMPLE_LIMIT = 100_000;

/**
 * Switch the pack entry to a probe that imports the runtime, and time each tick's runTick and the rest up to the state commit.
 * The timing wraps the two calls of startTicking in this copy of the bundle without changing what they do;
 * a changed loop body fails here instead of silently losing the measurement (#733).
 */
export function addRuntimeProbe(packDir: string): void {
  const bundle = join(packDir, "scripts", "main.js");
  const source = readFileSync(bundle, "utf8");
  const matches = source.match(TICK_BODY)?.length ?? 0;
  if (matches !== 1) throw Error(`runtime tick loop not found once in the bundle (${matches})`);
  writeFileSync(bundle, source.replace(TICK_BODY, `const tickStart = Date.now(); globalThis.__je2beInTick = true;
      try { $1 } finally { globalThis.__je2beInTick = false; }
      const tickRun = Date.now(); $2$3
      const tickCost = globalThis.__je2beTickCost ??= []; tickCost.push([tickStart, tickRun - tickStart, Date.now() - tickRun]);
      if (tickCost.length > ${TICK_SAMPLE_LIMIT}) tickCost.shift();`));
  writeFileSync(join(packDir, "scripts", "probe.js"), PROBE);
  const file = join(packDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8")) as {modules: {entry: string}[]};
  manifest.modules[0]!.entry = "scripts/probe.js";
  writeFileSync(file, JSON.stringify(manifest, null, 2));
}

let next = 1;
export async function probe<T>(bds: BedrockServer, op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  const id = next++;
  bds.console(`scriptevent je2be:probe ${JSON.stringify({id, op, ...args})}`);
  const line = await bds.waitForLog(l => l.includes(`JE2BE_PROBE {"id":${id},`), timeoutMs, `probe ${op}`);
  const res = JSON.parse(line.slice(line.indexOf("JE2BE_PROBE ") + 12)) as {ok: boolean; result?: T; error?: string};
  if (!res.ok) throw Error(`probe ${op}: ${res.error}`);
  return res.result as T;
}

export interface TickCostSamples {
  /** Date.now() at each tick callback, runTick ms, commitState ms (1 ms resolution). */
  samples: [number, number, number][];
  propertyBytes: number;
  propertyKeys: number;
  /** Inclusive ms and calls of timed session methods inside runTick, by call path (#770). */
  stages?: Record<string, [number, number]>;
}

/** Take every tick sample recorded since the last call, with the current dynamic property totals. */
export async function probeTickCost(bds: BedrockServer): Promise<TickCostSamples> {
  const samples: [number, number, number][] = [];
  for (;;) {
    const part = await probe<TickCostSamples & {remaining: number}>(bds, "tickCost", {take: 2000});
    samples.push(...part.samples);
    if (!part.remaining) return {samples, propertyBytes: part.propertyBytes, propertyKeys: part.propertyKeys, ...(part.stages && {stages: part.stages})};
  }
}

const decode = (_key: string, value: unknown) =>
  value && typeof value === "object" && Array.isArray((value as {entries?: unknown}).entries)
    ? new Map((value as {entries: [string, unknown][]}).entries) : value;

/**
 * Read runtime storage of a converted world started with addRuntimeProbe, as plain values like the Java dump.
 * IDs the runtime does not hold are left out, so a required path under them is reported missing.
 */
export async function probeStorage(bds: BedrockServer, ids: string[], timeoutMs = 30_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const id = next++;
    bds.console(`scriptevent je2be:probe ${JSON.stringify({id, op: "storage", ids})}`);
    const line = await bds.waitForLog(l => l.includes(`JE2BE_PROBE {"id":${id},`), Math.max(1, deadline - Date.now()), "probe storage");
    const res = JSON.parse(line.slice(line.indexOf("JE2BE_PROBE ") + 12), decode) as {ok: boolean; result?: Record<string, NbtTag | null>; error?: string};
    if (res.ok) {
      return Object.fromEntries(Object.entries(res.result!).flatMap(([key, tag]) => tag ? [[key, nbtToPlain(tag)]] : []));
    }
    // After a restart the runtime assigns its session once initialization finishes.
    if (res.error !== "Error: runtime not initialized" || Date.now() > deadline) throw Error(`probe storage: ${res.error}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
