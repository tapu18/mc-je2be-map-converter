// #663: split the per-entity cost of function ticks in BDS. Usage and the meaning of each field: README.md.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, cpus, platform, release, totalmem, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { MappingLookup, nbt, writeNbt } from "@je2be/core";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { collectDatapacks } from "../../packages/converter/src/datapacks.ts";
import { fixedJavaDataVersion, javaGrammarSources, setupJavaGrammar } from "../../packages/converter/src/java-grammars.ts";

const here = new URL("./", import.meta.url);
/** Each variant adds one step per selected entity to the previous one, ending at the #583 mix line. */
const variants: Record<string, string> = {
  enum: "execute if entity @e[tag=m]",
  as: "execute as @e[tag=m] run scoreboard players add #c bench 1",
  at: "execute as @e[tag=m] at @s run scoreboard players add #c bench 1",
  block: "execute as @e[tag=m] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add #c bench 1",
  self: "execute as @e[tag=m] run scoreboard players add @s bench 1",
  score: "execute as @e[tag=m] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add @s bench 1",
};
/** `score` lines interleaved with the delegated setblock of #583, to see whether `runCommand` grows with the entity count (#648). */
const nativeVariant = Array.from({length: 10}, (_, i) => `${variants.score}\nsetblock 31 -55 31 minecraft:${i % 2 ? "gold" : "iron"}_block`).join("\n") + "\n";
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {mean: values.reduce((a, b) => a + b, 0) / values.length, min: sorted[0], max: sorted.at(-1)};
};

it("splits per-entity function tick costs in BDS", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-entity-cost-"));
  const pack = join(root, "pack"), java = join(root, "java");
  mkdirSync(join(pack, "scripts"), {recursive: true});
  const folder = join(java, "datapacks/bench");
  mkdirSync(join(folder, "data/bench/function"), {recursive: true});
  const servers = JSON.parse(readFileSync(new URL("../../tools/servers.json", here), "utf8"));
  const grammar = await setupJavaGrammar(javaGrammarSources().find(g => g.version === servers.java.version)!);
  writeFileSync(join(java, "level.dat"), gzipSync(writeNbt({name: "", tag: nbt.compound({Data: nbt.compound({DataVersion: nbt.int(fixedJavaDataVersion), DataPacks: nbt.compound({Enabled: nbt.list("string", [nbt.string("vanilla"), nbt.string("file/bench")]), Disabled: nbt.list("string", [])})})})}, "java")));
  writeFileSync(join(folder, "pack.mcmeta"), JSON.stringify({pack: {min_format: [grammar.packFormat, grammar.packMinor ?? 0], max_format: [grammar.packFormat, grammar.packMinor ?? 0]}}));
  // Ten @e lines per tick, as in the 50-line #583 function.
  for (const [name, line] of Object.entries(variants)) writeFileSync(join(folder, `data/bench/function/${name}.mcfunction`), `${line}\n`.repeat(10));
  writeFileSync(join(folder, "data/bench/function/native.mcfunction"), nativeVariant);
  const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
  const converted = collectDatapacks(java, {mappings, blocksJson: paths.blocksReport});
  expect(converted.report.diagnostics).toEqual([]);
  expect(converted.report.functions).toBe(Object.keys(variants).length + 1);
  expect(converted.nativeCommands).toHaveLength(2);
  const fixture = `export const datapacks = ${JSON.stringify({schemaVersion: 1, packs: converted.packs})}; export const nativeCommands = ${JSON.stringify(converted.nativeCommands)}; export const blockStates = ${JSON.stringify(mappings.blockReadMappings())};`;
  const manifest = JSON.parse(readFileSync(new URL("../repeat-performance/pack/manifest.json", here), "utf8"));
  manifest.header.uuid = "06a60663-6853-4eec-973d-0d36d3f21a21";
  manifest.modules[0].uuid = "fe180663-6853-4eec-973d-0d36d3f21a21";
  manifest.header.name = "Entity tick cost probe";
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}, {module_name: "@minecraft/server-ui", version: "2.0.0"}];
  writeFileSync(join(pack, "manifest.json"), JSON.stringify(manifest));
  // Rewrite only this throwaway bundle. Fail if the measured product boundaries change.
  await build({entryPoints: [new URL("entity-probe.ts", here).pathname], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", platform: "neutral", target: "es2022", external: ["@minecraft/server", "@minecraft/server-ui"], plugins: [{name: "poc-profiling", setup(builder) {
    builder.onResolve({filter: /fixture\.js$/}, () => ({path: "fixture", namespace: "fixture"}));
    builder.onLoad({filter: /.*/, namespace: "fixture"}, () => ({contents: fixture, loader: "js"}));
    builder.onLoad({filter: /packages\/(core\/src\/runtime\/(entity-selection|command)|runtime-host\/src\/(native|host-api|score-projection))\.ts$/}, args => {
      let contents = readFileSync(args.path, "utf8");
      contents = `import { entityProfile } from ${JSON.stringify(resolve(new URL("entity-profile.ts", here).pathname))};\n` + contents;
      const replace = (from: string, to: string) => { if (!contents.includes(from)) throw Error(`profiling boundary missing: ${from}`); contents = contents.replace(from, to); };
      const wrapper = (exported: boolean, name: string, body: string) => `\n${exported ? "export " : ""}function ${name}(...args: Parameters<typeof measured_${name}>): ReturnType<typeof measured_${name}> { ${body} }`;
      if (args.path.endsWith("entity-selection.ts")) {
        replace("export function selectEntities(", "function measured_selectEntities(");
        contents += wrapper(true, "selectEntities", 'const self = args[2].kind === "selector" && args[2].selector.variable === "s"; const start = Date.now(); if (self) entityProfile.selectorSelfCalls++; else entityProfile.selectorAllCalls++; try { return measured_selectEntities(...args); } finally { if (self) entityProfile.selectorSelfMs += Date.now() - start; else entityProfile.selectorAllMs += Date.now() - start; }');
      } else if (args.path.endsWith("command.ts")) {
        replace("export function executeCommand(", "function measured_executeCommand(");
        contents += wrapper(true, "executeCommand", "args[2] = {...defaultExecutionBudget, branches: 200000}; const start = Date.now(); try { return measured_executeCommand(...args); } finally { entityProfile.commandMs += Date.now() - start; }");
      } else if (args.path.endsWith("score-projection.ts")) {
        replace("export const snapshot = (", "const measured_snapshot = (");
        replace("export function project(", "function measured_project(");
        contents += wrapper(true, "snapshot", "const start = Date.now(); entityProfile.snapshotCalls++; try { return measured_snapshot(...args); } finally { entityProfile.snapshotMs += Date.now() - start; }");
        contents += wrapper(true, "project", "const start = Date.now(); entityProfile.projectCalls++; try { return measured_project(...args); } finally { entityProfile.projectMs += Date.now() - start; }");
      } else if (args.path.endsWith("native.ts")) {
        replace("export function executeNative(", "function measured_executeNative(");
        contents += wrapper(true, "executeNative", "const start = Date.now(); try { return measured_executeNative(...args); } finally { entityProfile.executeNativeMs += Date.now() - start; }");
      } else {
        replace("const result = source().runCommand(command);", "const commandSource = source(); const start = Date.now(); entityProfile.nativeCalls++; let result; try { result = commandSource.runCommand(command); } finally { entityProfile.nativeMs += Date.now() - start; }");
      }
      return {contents, loader: "ts"};
    });
  }}]});
  const output = process.env.JE2BE_ENTITY_COST_OUTPUT;
  const recording = !!output;
  const results = {date: new Date().toISOString(), environment: {bedrock: servers.bedrock.version, javaGrammar: grammar.version, scriptApi: SCRIPT_API_VERSION, node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), revision: execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim(), persistence573: "before"}, method: {timerResolutionMs: 1, variants: {...variants, native: nativeVariant}, linesPerTick: 10, branchBudget: 200000, recording, bundleSha256: createHash("sha256").update(readFileSync(join(pack, "scripts/main.js"))).digest("hex")}, api: [] as unknown[], ticks: [] as unknown[], warnings: [] as string[]};
  const save = () => { if (output) writeFileSync(output, JSON.stringify(results, null, 2) + "\n"); };
  let bds: BedrockServer | undefined;
  try {
    bds = await BedrockServer.start({behaviorPacks: [pack]});
    // `fill` places nothing until every chunk of its range is loaded (#1464). The probe lays the same floor again in every setup.
    await expect.poll(async () => (await bds!.exec("fill 0 -60 0 31 -60 31 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
    const send = async (event: string, config: Record<string, unknown>, label: string, timeout: number) => {
      const offset = bds!.log.length;
      bds!.console(`scriptevent ${event} ${JSON.stringify(config)}`);
      await bds!.waitForLog(line => line.includes(`${label} {"id":"${config.id}"`) || line.includes("ENTITY_ERROR"), timeout, String(config.id));
      const logs = bds!.log.slice(offset);
      expect(logs.filter(line => line.includes("ENTITY_ERROR"))).toEqual([]);
      const line = logs.find(entry => entry.includes(`${label} `))!;
      return JSON.parse(line.slice(line.indexOf(`${label} `) + label.length + 1));
    };
    const sizes = recording ? [50, 200, 800] : [50];
    const matches = (entities: number) => recording ? [entities, entities / 10, 1] : [entities, entities / 10];
    for (const entities of sizes) for (const matched of matches(entities)) {
      const id = `api-${entities}-${matched}`, startLoad = loadavg();
      const api = await send("je2be:entity-api", {id, entities, matched, visits: recording ? 20000 : 1000}, "ENTITY_API", 600000);
      expect(api.sink).toBe(true);
      results.api.push({...api, startLoad});
      console.log(JSON.stringify({id, semantics: api.semantics}));
      save();
    }
    for (const entities of sizes) for (const matched of matches(entities)) for (const variant of [...Object.keys(variants), "native"]) {
      const id = `tick-${entities}-${matched}-${variant}`, startLoad = loadavg();
      const sampling = recording ? {warmup: 1, samples: entities >= 800 ? 3 : 5} : {warmup: 1, samples: 2};
      const run = await send("je2be:entity-tick", {id, entities, matched, variant, ...sampling}, "ENTITY_TICK", 600000);
      expect(run).toMatchObject({id, ok: true});
      expect(run.samples).toHaveLength(sampling.samples);
      const calls = 10 * matched * ({at: 1, block: 1, self: 1, score: 2, native: 2}[variant] ?? 0);
      for (const sample of run.samples) {
        expect(sample.selectorAllCalls).toBe(10);
        expect(sample.selectorSelfCalls).toBe(calls);
        expect(sample.nativeCalls).toBe(variant === "native" ? 10 : 0);
        expect(sample.coreRestMs).toBeGreaterThanOrEqual(0);
        expect(sample.hostRestMs).toBeGreaterThanOrEqual(0);
      }
      const metrics = Object.fromEntries(Object.keys(run.samples[0]).filter(key => key.endsWith("Ms")).map(key => [key, stats(run.samples.map((s: Record<string, number>) => s[key]!))]));
      results.ticks.push({id, entities, matched, variant, sampling, startLoad, metrics, samples: run.samples});
      console.log(JSON.stringify({id, totalMs: metrics.totalMs, selectorAllMs: metrics.selectorAllMs, selectorSelfMs: metrics.selectorSelfMs, syncMs: metrics.syncMs, projectMs: metrics.projectMs}));
      save();
    }
    results.warnings = bds.log.filter(line => /\b(?:WARN|ERROR)\].*?(?:watchdog|slow|spike)|\bERROR\].*\[Scripting\]/i.test(line));
    save();
    expect(results.warnings.filter(line => /\bERROR\].*\[Scripting\]/i.test(line))).toEqual([]);
  } finally {
    try {
      if (bds) {
        if (output) writeFileSync(output + ".log", bds.log.join("\n") + "\n");
        await bds.stop();
      }
    } finally { rmSync(root, {recursive: true, force: true}); }
  }
}, 1_800_000);
