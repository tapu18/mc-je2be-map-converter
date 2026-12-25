// #1518: count the function lines that read the same as one tick before. README.md tells how to read the numbers.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { MappingLookup, nbt, writeNbt } from "@je2be/core";
import { addLineHooks } from "../../packages/bridge/src/line-hooks.ts";
import type { UnchangedLines } from "../../packages/bridge/src/probe-contract.ts";
import { collectDatapacks } from "../../packages/converter/src/datapacks.ts";
import { fixedJavaDataVersion, javaGrammarSources, setupJavaGrammar } from "../../packages/converter/src/java-grammars.ts";
import { tickFunction } from "../function-tick-cost/mix.ts";

const here = new URL("./", import.meta.url);
const output = process.env.JE2BE_UNCHANGED_OUTPUT;

/** One line in each function, and the class that the line must get in every tick: strict, then loose and kept when they differ. */
const lines: Record<string, [line: string, strict: string, loose?: string, kept?: string]> = {
  gate: ["execute if score #gate bench matches 0 run scoreboard players set #zero bench 0", "same none"],
  count: ["scoreboard players add #count bench 1", "changed"],
  store: ["data modify storage bench:state value set value 1", "same none"],
  each: ["execute as @e[tag=still] run scoreboard players set @s bench 5", "same none"],
  tag: ["tag @e[tag=still] add on", "same write"],
  untag: ["tag @e[tag=on] remove on", "same write"],
  // `tag` and `untag` run before it in every tick.
  tagged: ["execute if entity @e[tag=on]", "same none", "same none", "touched"],
  move: ["execute as @e[tag=moving] at @s run tp @s ~0.01 ~ ~", "changed"],
  // The selector looks at the position of the moving entity too, but finds the same entities.
  near: ["execute if entity @e[type=minecraft:armor_stand,x=0,y=-59,z=0,distance=..50]", "changed", "same none"],
  sound: ["particle minecraft:flame 0 -50 0", "same once"],
  random: ["execute store result score #r bench run random value 1..1000000", "diverged"],
  block: ["execute if block 3 -60 3 minecraft:stone run scoreboard players set #zero bench 0", "same none"],
  call: ["function bench:gate", "same none"],
};
const sizes = [50, 200, 800];
let bds: BedrockServer, root: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "je2be-unchanged-"));
  const pack = join(root, "pack"), java = join(root, "java"), folder = join(java, "datapacks/bench");
  mkdirSync(join(pack, "scripts"), { recursive: true });
  mkdirSync(join(folder, "data/bench/function"), { recursive: true });
  const servers = JSON.parse(readFileSync(new URL("../../tools/servers.json", here), "utf8"));
  const grammar = await setupJavaGrammar(javaGrammarSources().find((source) => source.version === servers.java.version)!);
  writeFileSync(join(java, "level.dat"), gzipSync(writeNbt({ name: "", tag: nbt.compound({ Data: nbt.compound({ DataVersion: nbt.int(fixedJavaDataVersion), DataPacks: nbt.compound({ Enabled: nbt.list("string", [nbt.string("vanilla"), nbt.string("file/bench")]), Disabled: nbt.list("string", []) }) }) }) }, "java")));
  const format = [grammar.packFormat, grammar.packMinor ?? 0];
  writeFileSync(join(folder, "pack.mcmeta"), JSON.stringify({ pack: { min_format: format, max_format: format } }));
  for (const [name, [line]] of Object.entries(lines)) writeFileSync(join(folder, `data/bench/function/${name}.mcfunction`), `${line}\n`);
  for (const size of sizes) writeFileSync(join(folder, `data/bench/function/tick${size}.mcfunction`), tickFunction(size));
  const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
  const converted = collectDatapacks(java, { mappings, blocksJson: paths.blocksReport });
  // Bedrock draws particles in its own way.
  expect(converted.report.diagnostics.filter(({ reason }) => reason !== "native rewrite changed")).toEqual([]);
  const fixture = `export const datapacks = ${JSON.stringify({ schemaVersion: 1, packs: converted.packs })}; export const nativeCommands = ${JSON.stringify(converted.nativeCommands)}; export const blockStates = ${JSON.stringify(mappings.blockReadMappings())};`;
  const manifest = JSON.parse(readFileSync(new URL("../repeat-performance/pack/manifest.json", here), "utf8"));
  manifest.header.uuid = "06a61518-6853-4eec-973d-0d36d3f21a21";
  manifest.modules[0].uuid = "fe181518-6853-4eec-973d-0d36d3f21a21";
  manifest.header.name = "Unchanged lines probe";
  manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }, { module_name: "@minecraft/server-ui", version: "2.0.0" }];
  writeFileSync(join(pack, "manifest.json"), JSON.stringify(manifest));
  const bundle = await build({
    entryPoints: [new URL("probe.ts", here).pathname], write: false, bundle: true, format: "esm", platform: "neutral", target: "es2022", external: ["@minecraft/server", "@minecraft/server-ui"],
    plugins: [{ name: "fixture", setup(builder) {
      builder.onResolve({ filter: /fixture\.js$/ }, () => ({ path: "fixture", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: fixture, loader: "js" }));
    } }],
  });
  writeFileSync(join(pack, "scripts/main.js"), addLineHooks(bundle.outputFiles[0]!.text));
  bds = await BedrockServer.start({ behaviorPacks: [pack] });
  await vi.waitFor(async () => expect((await bds.exec("fill 0 -60 0 31 -60 31 stone")).result?.successCount).toBe(1), { timeout: 20_000, interval: 200 });
}, 240_000);

afterAll(async () => {
  await bds?.stop();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function ask<T>(event: string, message: string, id: string, name: string): Promise<T> {
  const mark = `${name} {"id":${JSON.stringify(id)},`, offset = bds.log.length;
  bds.console(`scriptevent ${event} ${message}`);
  await bds.waitForLog((line) => line.includes(mark) || line.includes("UNCHANGED_ERROR"), 120_000, message);
  const log = bds.log.slice(offset);
  expect(log.filter((line) => line.includes("UNCHANGED_ERROR"))).toEqual([]);
  const line = log.find((entry) => entry.includes(mark))!;
  return JSON.parse(line.slice(line.indexOf(mark) + name.length + 1)) as T;
}
const measure = (config: { id: string; functions: string[]; entities: number; ticks: number; trace: boolean }) =>
  ask<{ times: number[]; unchanged?: UnchangedLines }>("je2be:unchanged", JSON.stringify(config), config.id, "UNCHANGED_DONE");

it("tells the lines that read the same, and what they did, from the others", async () => {
  const ticks = 10;
  const { unchanged } = await measure({ id: "classes", functions: Object.keys(lines).map((name) => `bench:${name}`), entities: 4, ticks, trace: true });
  const { functions } = unchanged!;
  const classes = (level: string, name: string) => Object.fromEntries(Object.entries(functions).filter(([key]) => key.startsWith(`${level} bench:${name} `)).map(([key, [count]]) => [key.slice(`${level} bench:${name} `.length), count]));
  const looseCount: Record<string, number> = {};
  for (const [name, [, strict, loose = strict, kept = strict]] of Object.entries(lines)) {
    // `call` runs the line of `gate` once more.
    const count = name === "gate" ? 2 * ticks : ticks;
    expect.soft(classes("strict", name), `${name}, strict`).toEqual({ [strict]: count });
    expect.soft(classes("kept", name), `${name}, kept`).toEqual({ [kept]: count });
    looseCount[loose] = (looseCount[loose] ?? 0) + count;
  }
  expect(Object.fromEntries(Object.entries(unchanged!.loose).map(([label, [count]]) => [label, count]))).toEqual(looseCount);
  expect(unchanged!.timed.ticks).toBe(ticks);
  expect(Object.values(unchanged!.timed.strict).reduce((n, [count]) => n + count, 0)).toBeCloseTo((Object.keys(lines).length + 1) * ticks);
  expect(unchanged!.lines).toBe((Object.keys(lines).length + 1) * ticks);
}, 180_000);

it("finds no event for most changes that a line can read", async () => {
  const { seen, changed, subscribed } = await ask<{ seen: Record<string, string[]>; changed: Record<string, boolean>; subscribed: number }>("je2be:events", "events", "events", "UNCHANGED_EVENTS");
  console.log(JSON.stringify({ seen, changed, subscribed }));
  expect(subscribed).toBeGreaterThan(40);
  expect(seen.spawn).toContain("entitySpawn");
  expect(seen.remove).toContain("entityRemove");
  for (const [name, happened] of Object.entries(changed)) {
    expect.soft(happened, name).toBe(name !== "nothing");
    if (!name.startsWith("a block falls")) expect.soft(seen[name], name).toEqual([]);
  }
}, 120_000);

it("measures the synthetic tick functions of #583", async () => {
  const cases = output ? [[50, 0], [200, 0], [800, 0], [50, 50], [200, 50]] as const : [[50, 0], [50, 5]] as const;
  const results = [];
  for (const [size, entities] of cases) {
    const ticks = !output ? 5 : entities ? 20 : 60, config = { functions: [`bench:tick${size}`], entities, ticks }, load = loadavg()[0]!;
    const plain = await measure({ id: `${size}-${entities}-plain`, ...config, trace: false });
    const { times, unchanged } = await measure({ id: `${size}-${entities}`, ...config, trace: true });
    expect(unchanged!.lines).toBe(size * ticks);
    // Every score and block of this fixture changes in each tick, so only the gate, the storage and a selector
    // without entities read the same.
    expect(unchanged!.strict["same none"]![0]).toBe(size / 5 * (entities ? 2 : 3) * ticks);
    expect(unchanged!.timed.strict["same none"]![0]).toBeCloseTo(size / 5 * (entities ? 2 : 3) * unchanged!.timed.ticks);
    results.push({ size, entities, load, plain: plain.times, times, unchanged });
  }
  if (output) writeFileSync(output, JSON.stringify(results));
}, 600_000);
