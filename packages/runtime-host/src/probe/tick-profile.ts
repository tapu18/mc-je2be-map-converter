import * as server from "@minecraft/server";
import { system, world } from "@minecraft/server";
import type { ApiCalls, CapacityLevel, HostCalls, ProfileMode, TickLines, TickProfile } from "../../../bridge/src/probe-contract.ts";
import { probeHooks, session } from "../main.js";
import { exclusiveTime } from "./exclusive-time.ts";
import { LineSkips, type SkipCounts } from "./line-skips.ts";
import { lineTracer, type LineTracer } from "./unchanged-lines.ts";

// What a tick of `smoke:corpus` spends its time on (#1443, tools/tick-profile.ts). Each mode runs in its own observation,
// so the cost of one measurement is not in another:
// - "plain": nothing but runTick itself
// - "lines": exclusive time by function and part, which adds up to runTick
// - "calls": Script API calls, repeated reads and the share of markers. Slow; read its counts, not its runTick
// - "unchanged": lines that read the same as one tick before (#1518, unchanged-lines.ts)
// - "skip", "skipTimed", "skipCheck": lines that would change nothing are left out (#1593, line-skips.ts); with the time of
//   its parts; or run anyway and compared
// - "capacity": the tick rate when a script callback takes a given time, with the runtime stopped

export interface TickProfiler {
  start(now: number): void;
  end(): void;
  /** After the window, with the world still running. */
  finish(): Promise<TickProfile>;
}

/** Host operations and delegated commands that change nothing a later read could see. */
const reads = /^(?:entities|entityById|random|shuffle|takeRewards|broadcast|entityPredicateFlag|lookedAtEntity|isBlockLoaded|relatedEntities|entityMotion|entityUuid|hasNativeBlockCondition|matchBlock|worldSpawn|isLoaded|heightmapY|worldTime|gameRule|diagnostic|unsupportedLine|functionStarted|functionFailure|executionCharged|read[A-Z]\w*|runNative:(?:gamerule|particle|playsound|stopsound|say|tellraw|title))$/;

export function entitiesShape(hint: {tags: readonly string[]; playersOnly: boolean} | undefined): string {
  return `entities${hint?.playersOnly ? "[players]" : hint?.tags.length ? "[tags]" : ""}`;
}
const operation = (name: string, args: unknown[]) => name === "entities" ? entitiesShape(args[0] as Parameters<typeof entitiesShape>[0]) : name;

function lines(): TickProfiler {
  const total: TickLines = {};
  const times = exclusiveTime({line: origin => origin.function, operation});
  return {
    start: now => times.start(now),
    end() {
      times.end();
      for (const [key, [ms, calls]] of Object.entries(times.take())) {
        const entry = total[key] ??= [0, 0];
        entry[0] += ms; entry[1] += calls;
      }
    },
    finish: async () => ({lines: total}),
  };
}

/** The delegated command and what it selects: "tag @s", "kill @e[]". */
function commandForm(source: string): string {
  const run = source.slice(source.includes(" run ") ? source.lastIndexOf(" run ") + 5 : 0);
  const [, name = "?", target = ""] = /^(\S+)(?: (@\w\[?))?/.exec(run) ?? [];
  return `${name} ${target.replace("[", "[]")}`.trim();
}

const enumerations = 20;

function calls(): TickProfiler {
  const host: Record<string, HostCalls> = {}, api: Record<string, ApiCalls> = {}, queries: Record<string, number> = {};
  const inThisTick = new Set<string>(), sinceChange = new Set<string>(), apiInThisTick = new Set<string>();
  const fixed: string[] = [], fields: Record<string, [ms: number, calls: number]> = {};
  let instructions = 0;
  let inTick = false, inHost = false, inApi = false, watched = false;

  const forms: Record<string, [ms: number, calls: number]> = {};

  /** Runs with inApi set, so what it reads is not counted. */
  function identity(self: unknown): {key?: string; marker: boolean} {
    try {
      if (self instanceof server.Entity) return {key: self.id, marker: self.typeId === "je2be:marker"};
      if (self instanceof server.Dimension) return {key: self.id, marker: false};
      if (self instanceof server.Block) return {key: `${self.dimension.id} ${self.x} ${self.y} ${self.z}`, marker: false};
      if (self instanceof server.ScoreboardObjective) return {key: self.id, marker: false};
      if (self instanceof server.World || self instanceof server.Scoreboard) return {key: "", marker: false};
    } catch { /* an invalid object */ }
    return {marker: false};
  }
  /** Arguments as text; an entity by its ID. Undefined when they cannot be compared. */
  function argumentKey(args: unknown[]): string | undefined {
    try { return JSON.stringify(args.map(arg => arg instanceof server.Entity || arg instanceof server.ScoreboardIdentity ? String(arg.id) : arg)); }
    catch { return undefined; }
  }
  function watchApi(name: string, original: (...args: unknown[]) => unknown) {
    return function (this: unknown, ...args: unknown[]): unknown {
      if (!inTick || inApi) return original.apply(this, args);
      inApi = true;
      try {
        const {key: target, marker} = identity(this), given = argumentKey(args);
        let repeated = false;
        if (target !== undefined && given !== undefined) {
          const key = `${name} ${target} ${given}`;
          repeated = apiInThisTick.has(key);
          apiInThisTick.add(key);
        }
        if (name === "Dimension.getEntities") {
          const key = `${target} ${JSON.stringify(args[0] ?? {})}`;
          queries[key] = (queries[key] ?? 0) + 1;
        }
        const start = Date.now();
        try { return original.apply(this, args); }
        finally {
          const ms = Date.now() - start, entry = api[name] ??= {ms: 0, calls: 0, repeated: 0, repeatedMs: 0, marker: 0, markerMs: 0, core: 0, coreMs: 0};
          entry.ms += ms; entry.calls++;
          if (repeated) { entry.repeated++; entry.repeatedMs += ms; }
          if (marker) { entry.marker++; entry.markerMs += ms; }
          if (!inHost) { entry.core++; entry.coreMs += ms; }
        }
      } finally { inApi = false; }
    };
  }
  function watch(): void {
    if (watched || !session) return;
    watched = true;
    for (const [className, type] of Object.entries(server) as [string, unknown][]) {
      const prototype = typeof type === "function" ? type.prototype as object | undefined : undefined;
      if (!prototype) continue;
      for (const [name, descriptor] of Object.entries<PropertyDescriptor>(Object.getOwnPropertyDescriptors(prototype))) {
        if (name === "constructor") continue;
        const key = `${className}.${name}`;
        try {
          if (descriptor.get) Object.defineProperty(prototype, name, {...descriptor, get: watchApi(key, descriptor.get)});
          else if (typeof descriptor.value === "function") Object.defineProperty(prototype, name, {...descriptor, value: watchApi(key, descriptor.value)});
        } catch { fixed.push(key); }
      }
    }
    const operations = session.state.host as unknown as Record<string, unknown>;
    for (const [name, value] of Object.entries(operations)) {
      if (typeof value !== "function") continue;
      const run = value as (...args: unknown[]) => unknown;
      operations[name] = (...args: unknown[]) => {
        if (!inTick || inHost) return run.apply(operations, args);
        const native = name === "runNative", label = native ? `runNative:${(args[0] as {name: string}).name}` : operation(name, args);
        const key = `${label} ${JSON.stringify(native ? args.slice(1, 3) : args)}`;
        const repeated = inThisTick.has(key), unchanged = sinceChange.has(key), changing = !reads.test(native ? label : name);
        inThisTick.add(key);
        inHost = true;
        const start = Date.now();
        try { return run.apply(operations, args); }
        finally {
          const ms = Date.now() - start, entry = host[label] ??= {ms: 0, calls: 0, repeated: 0, repeatedMs: 0, unchanged: 0, unchangedMs: 0, changing};
          entry.ms += ms; entry.calls++;
          if (name === "executionCharged") instructions += args[0] as number;
          if (name === "readEntityField") { const field = fields[String(args[1])] ??= [0, 0]; field[0] += ms; field[1]++; }
          if (native) { const form = forms[commandForm(String(args[2]))] ??= [0, 0]; form[0] += ms; form[1]++; }
          if (repeated) { entry.repeated++; entry.repeatedMs += ms; }
          if (changing) sinceChange.clear();
          else {
            if (unchanged) { entry.unchanged++; entry.unchangedMs += ms; }
            sinceChange.add(key);
          }
          inHost = false;
        }
      };
    }
  }

  function entityCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const id of ["overworld", "nether", "the_end"]) {
      for (const entity of world.getDimension(id).getEntities()) counts[entity.typeId] = (counts[entity.typeId] ?? 0) + 1;
    }
    return counts;
  }
  /** Mean ms of asking each query of the window again and reading the IDs, as the roster does. */
  function enumerate(asked: readonly {dimension: string; query: server.EntityQueryOptions}[]): number[] {
    const sums = asked.map(() => 0);
    for (let round = 0; round < 3; round++) for (const [i, {dimension, query}] of asked.entries()) {
      const source = world.getDimension(dimension), start = Date.now();
      for (let n = 0; n < enumerations; n++) for (const entity of source.getEntities(query)) void entity.id;
      sums[i]! += Date.now() - start;
    }
    return sums.map(sum => sum / (3 * enumerations));
  }

  /** Mean µs of single operations, to compare a delegated command with the calls that could replace it. */
  function singles(): Record<string, number> {
    const overworld = world.getDimension("overworld"), marker = overworld.getEntities({type: "je2be:marker"})[0];
    const none = "je2be_probe_none", prefix = "execute in overworld positioned 0.0 0.0 0.0 rotated 0.0 0.0 anchored feet run ";
    const operations: Record<string, () => unknown> = {
      "execute … run tag @e[tag=(none)] add": () => overworld.runCommand(`${prefix}tag @e[tag=${none}] add ${none}2`),
      "tag @e[tag=(none)] add": () => overworld.runCommand(`tag @e[tag=${none}] add ${none}2`),
      "execute … run tag @e[tag=!(none)] remove (none)": () => overworld.runCommand(`${prefix}tag @e[tag=!${none}] remove ${none}`),
      "execute … run kill @e[tag=(none)]": () => overworld.runCommand(`${prefix}kill @e[tag=${none}]`),
      "getEntities({tags}) → 0": () => overworld.getEntities({tags: [none]}),
      "getEntities({tags, excludeTags}) → 0": () => overworld.getEntities({tags: [none], excludeTags: [none]}),
      "addTag + removeTag": () => { marker?.addTag(none); marker?.removeTag(none); },
      "Date.now()": () => Date.now(),
    };
    const result: Record<string, number> = {};
    for (const [name, run] of Object.entries(operations)) {
      const start = Date.now();
      for (let n = 0; n < 500; n++) run();
      result[name] = (Date.now() - start) * 1000 / 500;
    }
    return result;
  }

  return {
    start() { watch(); inTick = true; },
    end() { inTick = false; inThisTick.clear(); sinceChange.clear(); apiInThisTick.clear(); },
    async finish() {
      session!.halt();
      await system.waitTicks(5);
      const entities = entityCounts(), single = singles();
      const asked = Object.entries(queries).map(([key, count]) => {
        const at = key.indexOf(" ");
        return {dimension: key.slice(0, at), query: JSON.parse(key.slice(at + 1)) as server.EntityQueryOptions, count};
      });
      const withMarkers = enumerate(asked);
      await system.waitTicks(5);
      for (const id of ["overworld", "nether", "the_end"]) for (const marker of world.getDimension(id).getEntities({type: "je2be:marker"})) marker.remove();
      await system.waitTicks(5);
      const withoutMarkers = enumerate(asked);
      return {host, forms, fields, instructions, singles: single, api, fixed, entities, enumerations: asked.map(({query, count}, i) => ({
        kind: query.type === "minecraft:player" ? "players" : query.type ? "type" : query.tags ? "tags" : "all", count, withMarkers: withMarkers[i]!, withoutMarkers: withoutMarkers[i]!,
      }))};
    },
  };
}

/** Mean µs of the comparisons that would tell what changed since the previous tick, over what is loaded. */
function changeChecks(): Record<string, number> {
  const all = ["overworld", "nether", "the_end"].flatMap(id => world.getDimension(id).getEntities()), result: Record<string, number> = {};
  const overworld = world.getDimension("overworld"), at = all[0]?.location ?? world.getDefaultSpawnLocation();
  const block = {x: Math.floor(at.x), y: Math.max(-60, Math.min(300, Math.floor(at.y))), z: Math.floor(at.z)};
  const each = (name: string, items: number, rounds: number, run: () => void) => {
    const start = Date.now();
    for (let n = 0; n < rounds; n++) run();
    if (items) result[name] = (Date.now() - start) * 1000 / (rounds * items);
  };
  result.entities = all.length;
  each("getEntities() / entity", all.length, 100, () => { for (const id of ["overworld", "nether", "the_end"]) world.getDimension(id).getEntities(); });
  let sum = 0;
  each("location / entity", all.length, 100, () => { for (const entity of all) { const {x, y, z} = entity.location; sum += x + y + z; } });
  each("getRotation / entity", all.length, 100, () => { for (const entity of all) sum += entity.getRotation().y; });
  each("getTags / entity", all.length, 100, () => { for (const entity of all) sum += entity.getTags().length; });
  each("getBlock + permutation / block", 1, 5000, () => { if (overworld.getBlock(block)?.permutation) sum++; });
  // What deciding to leave a line out costs at least: compare the versions of four things with those the line saw.
  const versions = Array.from({length: 2000}, () => ({now: 1})), kept = Array.from({length: 1000}, (_, i) => [0, 1, 2, 3].map(n => ({of: versions[(i * 7 + n) % 2000]!, seen: 1})));
  each("version check of 4 reads / line", kept.length, 50, () => { for (const reads of kept) { let same = true; for (const {of, seen} of reads) if (of.now !== seen) same = false; if (same) sum++; } });
  return result;
}

function unchanged(ticks: number): TickProfiler {
  let tracer: LineTracer | undefined;
  return {
    start(now) { (tracer ??= lineTracer(session!, Math.floor(ticks / 2) - 1)).start(now); },
    end() { tracer!.end(); },
    async finish() {
      session!.halt();
      await system.waitTicks(5);
      return {unchanged: {...tracer!.result(), checks: changeChecks()}};
    },
  };
}

/** What `after` counted since `before`. The state at the end is not a difference. */
function since(before: SkipCounts, after: SkipCounts): Record<string, unknown> {
  const minus = (a: unknown, b: unknown): unknown => typeof a === "number" ? a - (b as number ?? 0)
    : Object.fromEntries(Object.entries(a as object).map(([key, value]) => [key, minus(value, (b as Record<string, unknown> | undefined)?.[key])]));
  const {kept, valid, cells, links} = after;
  return {...minus(after, before) as object, kept, valid, cells, links};
}

/** Mean µs of the steps that `line-skips.ts` adds to a line, on lines of their own after the window. */
function skipSteps(skips: LineSkips): Record<string, number> {
  const {scores} = session!.state, result: Record<string, number> = {}, n = 20_000;
  const context = {position: [0, 0, 0] as [number, number, number], rotation: [0, 0] as [number, number], anchor: "feet" as const, dimension: "minecraft:overworld"};
  const line = {source: "probe", context: []}, done = {success: true as const, result: 1};
  const names = Array.from({length: 11}, (_, i) => `#p${i}`), objective = "je2be_probe";
  const each = (name: string, run: (i: number) => void) => {
    const start = Date.now();
    for (let i = 0; i < n; i++) run(i);
    result[name] = (Date.now() - start) * 1000 / n;
  };
  scores.addObjective(objective);
  skips.begin();
  const run = (reads: number) => { if (!skips.enter(line, context, true, "probe", 1)) { for (let k = 0; k <= reads; k++) scores.get(names[k]!, objective); skips.leave(done); } };
  run(0);
  each("line left out", () => run(0));
  each("write that nothing read", i => { scores.set("#none", objective, i); });
  each("write that drops one line, and that line kept again with 1 read", i => { scores.set("#p0", objective, i); run(0); });
  each("the same with 11 reads", i => { scores.set("#p0", objective, i + n); run(10); });
  each("score read outside a line", () => { scores.get("#p0", objective); });
  skips.end();
  return result;
}

function skip(mode: ProfileMode): TickProfiler {
  let skips: LineSkips | undefined, before: SkipCounts | undefined;
  const mismatches: string[] = [];
  probeHooks.skip = (state, roster) => skips = new LineSkips(state, {
    mode: mode === "skipCheck" ? "check" : "skip", timed: mode === "skipTimed", list: hint => roster.select(hint), report: message => { if (mismatches.length < 50) mismatches.push(message); },
  });
  return {
    start() { before ??= structuredCopy(skips!.result()); },
    end() {},
    async finish() {
      const counts = since(before!, skips!.result());
      session!.halt();
      await system.waitTicks(5);
      return {skipped: {counts, mismatches, steps: {...skips!.rereads(20), ...skipSteps(skips!)}}};
    },
  };
}
const structuredCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const levels = [0, 10, 20, 30, 35, 40, 45, 50, 60, 0], levelTicks = 100;

function capacity(): TickProfiler {
  return {
    start() {}, end() {},
    async finish() {
      session!.halt();
      await system.waitTicks(20);
      const result: CapacityLevel[] = [];
      for (const busy of levels) {
        const starts: number[] = [];
        await new Promise<void>(resolve => {
          const run = system.runInterval(() => {
            const start = Date.now();
            starts.push(start);
            if (starts.length > levelTicks) { system.clearRun(run); resolve(); return; }
            while (Date.now() - start < busy) { /* busy */ }
          }, 1);
        });
        const gaps = starts.slice(1).map((at, i) => at - starts[i]!).sort((a, b) => a - b);
        result.push({busy, mean: (starts[levelTicks]! - starts[0]!) / levelTicks, median: gaps[levelTicks / 2]!, p95: gaps[Math.ceil(levelTicks * 0.95) - 1]!});
      }
      return {capacity: result};
    },
  };
}

export function tickProfiler(mode: ProfileMode, ticks: number): TickProfiler {
  switch (mode) {
    case "plain": return {start() {}, end() {}, finish: async () => ({})};
    case "lines": return lines();
    case "calls": return calls();
    case "unchanged": return unchanged(ticks);
    case "skip": case "skipTimed": case "skipCheck": return skip(mode);
    case "capacity": return capacity();
  }
}
