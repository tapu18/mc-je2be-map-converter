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
import { defaultExecutionBudget } from "../../packages/core/src/runtime/command.ts";
import { tickTimeBudgetMs } from "../../packages/runtime-host/src/tick-budget.ts";
import { collectDatapacks } from "../../packages/converter/src/datapacks.ts";
import { fixedJavaDataVersion, javaGrammarSources, setupJavaGrammar } from "../../packages/converter/src/java-grammars.ts";

type Sample = Record<string, number>;
type Mode = "default" | "extended" | "guarded";
const here = new URL("./", import.meta.url);
const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return {mean: values.reduce((a, b) => a + b, 0) / values.length, p50: sorted[Math.ceil(values.length * .5) - 1], p95: sorted[Math.ceil(values.length * .95) - 1], max: sorted.at(-1)};
};
it("measures converted synthetic tick functions and verifies effects and persistence in BDS", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-tick-cost-"));
  const pack = join(root, "pack"), java = join(root, "java");
  mkdirSync(join(pack, "scripts"), {recursive: true});
  const folder = join(java, "datapacks/bench");
  mkdirSync(join(folder, "data/bench/function"), {recursive: true});
  mkdirSync(join(folder, "data/minecraft/tags/function"), {recursive: true});
  const servers = JSON.parse(readFileSync(new URL("../../tools/servers.json", here), "utf8"));
  const grammar = await setupJavaGrammar(javaGrammarSources().find(g => g.version === servers.java.version)!);
  writeFileSync(join(java, "level.dat"), gzipSync(writeNbt({name: "", tag: nbt.compound({Data: nbt.compound({DataVersion: nbt.int(fixedJavaDataVersion), DataPacks: nbt.compound({Enabled: nbt.list("string", [nbt.string("vanilla"), nbt.string("file/bench")]), Disabled: nbt.list("string", [])})})})}, "java")));
  writeFileSync(join(folder, "pack.mcmeta"), JSON.stringify({pack: {min_format: [grammar.packFormat, grammar.packMinor ?? 0], max_format: [grammar.packFormat, grammar.packMinor ?? 0]}}));
  const mix = [
    "scoreboard players operation #value bench += #one bench",
    "execute if score #gate bench matches 0 run scoreboard players set #gate bench 0",
    "execute as @e[tag=bench] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add @s bench 1",
    "data modify storage bench:state value set value 1",
    "setblock 20 -59 0 minecraft:gold_block",
  ];
  for (const lines of [50, 200, 800, 1600]) writeFileSync(join(folder, `data/bench/function/tick${lines}.mcfunction`), Array.from({length: lines}, (_, i) => i % 5 === 4 && Math.floor(i / 5) % 2 === 0 ? "setblock 20 -59 0 minecraft:iron_block" : mix[i % mix.length]).join("\n") + "\n");
  writeFileSync(join(folder, "data/minecraft/tags/function/tick.json"), JSON.stringify({values: ["bench:tick50"]}));
  const mappings = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")));
  const converted = collectDatapacks(java, {mappings, blocksJson: paths.blocksReport});
  expect(converted.report.diagnostics).toEqual([]);
  expect(converted.report.functions).toBe(4);
  expect(converted.nativeCommands).toHaveLength(2);
  const fixture = `export const datapacks = ${JSON.stringify({schemaVersion: 1, packs: converted.packs})}; export const nativeCommands = ${JSON.stringify(converted.nativeCommands)}; export const blockStates = ${JSON.stringify(mappings.blockReadMappings())};`;
  const manifest = JSON.parse(readFileSync(new URL("../repeat-performance/pack/manifest.json", here), "utf8"));
  manifest.header.uuid = "06a60583-6853-4eec-973d-0d36d3f21a21";
  manifest.modules[0].uuid = "fe180583-6853-4eec-973d-0d36d3f21a21";
  manifest.header.name = "Function tick cost probe";
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}, {module_name: "@minecraft/server-ui", version: "2.0.0"}];
  writeFileSync(join(pack, "manifest.json"), JSON.stringify(manifest));
  // Rewrite only this throwaway bundle. Fail if the measured product boundaries change.
  await build({entryPoints: [new URL("probe.ts", here).pathname], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", platform: "neutral", target: "es2022", external: ["@minecraft/server", "@minecraft/server-ui"], plugins: [{name: "poc-profiling", setup(builder) {
    builder.onResolve({filter: /fixture\.js$/}, () => ({path: "fixture", namespace: "fixture"}));
    builder.onLoad({filter: /.*/, namespace: "fixture"}, () => ({contents: fixture, loader: "js"}));
    builder.onLoad({filter: /packages\/(core\/src\/runtime\/(entity-selection|command)|runtime-host\/src\/(native|host-api))\.ts$/}, args => {
      let contents = readFileSync(args.path, "utf8");
      const profile = JSON.stringify(resolve(new URL("profile.ts", here).pathname));
      contents = `import { profile as costProfile, costLimits } from ${profile};\n` + contents;
      const replace = (from: string, to: string) => { if (!contents.includes(from)) throw Error(`profiling boundary missing: ${from}`); contents = contents.replace(from, to); };
      if (args.path.endsWith("entity-selection.ts")) {
        replace("export function selectEntities(", "function measuredSelectEntities(");
        contents += '\nexport function selectEntities(...args: Parameters<typeof measuredSelectEntities>): ReturnType<typeof measuredSelectEntities> { const start = Date.now(); costProfile.selectorCalls++; try { return measuredSelectEntities(...args); } finally { costProfile.selectorMs += Date.now() - start; } }';
      } else if (args.path.endsWith("command.ts")) {
        replace("export function executeCommand(", "function measuredExecuteCommand(");
        replace("const failure = beforeNative?.(request);", "const beforeStart = Date.now(); const failure = beforeNative?.(request); costProfile.beforeNativeMs += Date.now() - beforeStart;");
        replace("export function prepareExecute(", "function measuredPrepareExecute(");
        replace("export function terminalRoute(", "function measuredTerminalRoute(");
        contents += '\nexport function prepareExecute(...args: Parameters<typeof measuredPrepareExecute>): ReturnType<typeof measuredPrepareExecute> { const start = Date.now(); try { return measuredPrepareExecute(...args); } finally { costProfile.prepareMs += Date.now() - start; } }';
        contents += '\nexport function terminalRoute(...args: Parameters<typeof measuredTerminalRoute>): ReturnType<typeof measuredTerminalRoute> { const start = Date.now(); try { return measuredTerminalRoute(...args); } finally { costProfile.routeMs += Date.now() - start; } }';
        contents += '\nexport function executeCommand(...args: Parameters<typeof measuredExecuteCommand>): ReturnType<typeof measuredExecuteCommand> { if (costLimits.extended) args[2] = {...defaultExecutionBudget, branches: 200000}; const start = Date.now(); try { return measuredExecuteCommand(...args); } finally { costProfile.commandMs += Date.now() - start; } }';
      } else if (args.path.endsWith("native.ts")) {
        replace("export function executeNative(", "function measuredExecuteNative(");
        contents += '\nexport function executeNative(...args: Parameters<typeof measuredExecuteNative>): ReturnType<typeof measuredExecuteNative> { const start = Date.now(); try { return measuredExecuteNative(...args); } finally { costProfile.executeNativeMs += Date.now() - start; } }';
      } else {
        replace("const result = source().runCommand(command);", "const commandSource = source(); const start = Date.now(); costProfile.nativeCalls++; let result; try { result = commandSource.runCommand(command); } finally { costProfile.nativeMs += Date.now() - start; }");
      }
      return {contents, loader: "ts"};
    });
  }}]});
  const recording = !!process.env.JE2BE_TICK_COST_OUTPUT;
  const properties = readFileSync(join(paths.bedrockServer, "server.properties"), "utf8");
  const hangThresholdMs = Number(properties.match(/^script-watchdog-hang-threshold=(\d+)/m)?.[1] ?? 10000);
  const results = {date: new Date().toISOString(), environment: {bedrock: servers.bedrock.version, javaGrammar: grammar.version, scriptApi: SCRIPT_API_VERSION, node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), revision: execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim(), persistence573: "after"}, method: {timerResolutionMs: 1, mix, profiling: true, recording, hangThresholdMs, fullWorkloadBranches: 200000, defaultBranches: defaultExecutionBudget.branches, tickTimeBudgetMs, bundleSha256: createHash("sha256").update(readFileSync(join(pack, "scripts/main.js"))).digest("hex")}, runs: [] as Record<string, unknown>[], warnings: [] as string[]};
  let bds: BedrockServer | undefined;
  const workload = (lines: number, entities: number, modes: Mode[]) => ({lines, entities, modes});
  const cases = [
    // 241 and 251 branches: either side of the limit before #1364. Both complete.
    workload(50, 24, ["default"]),
    workload(50, 25, ["default"]),
    ...(recording
      ? [0, 50, 200].flatMap(entities => [50, 200, 800].map(lines => workload(lines, entities,
        ["default", "extended"])))
      // 32,001 branches: stopped by the branch limit or, on a slower machine, by the deadline.
      : [workload(50, 0, ["default"]), workload(800, 200, ["default"])]),
    // 64,001 branches. "guarded" lifts the branch limit, so only the deadline stops it: a complete run takes about 7,000 ms (#1511).
    workload(1600, 200, ["guarded"]),
  ];
  try {
    bds = await BedrockServer.start({behaviorPacks: [pack]});
    for (const {entities, lines, modes} of cases) {
      let defaultBudget: unknown;
      for (const mode of modes) {
        // Only as @e and the tick tag fan out in this fixture (#681).
        const exceedsBudget = mode === "default" && 1 + lines / 5 * entities > defaultExecutionBudget.branches;
        const sampling = mode === "guarded" || exceedsBudget || (mode === "default" && modes.length > 1) ? {samples: 1, warmup: 0}
          : recording && mode === "default" ? {samples: 4, warmup: 0}
          : entities === 0 && recording ? {samples: 60, warmup: 10} : entities === 200 ? {samples: 1, warmup: 0} : {samples: 3, warmup: 1};
        const id = `${lines}lines-${entities}entities-${mode}`, startLoad = loadavg();
        const offset = bds.log.length;
        bds.console(`scriptevent je2be:tick-cost ${JSON.stringify({id, lines, entities, mode, ...sampling})}`);
        await bds.waitForLog(line => line.includes(`TICK_DONE {"id":"${id}"`) || line.includes("TICK_ERROR"), 900000, id);
        const logs = bds.log.slice(offset);
        const decode = (label: string) => logs.filter(line => line.includes(label)).map(line => JSON.parse(line.slice(line.indexOf(label) + label.length)));
        expect(logs.filter(line => line.includes("TICK_ERROR"))).toEqual([]);
        const verified = decode("TICK_DONE ")[0];
        expect(verified).toMatchObject({id, ok: true, entities});
        // 200 lines with 200 entities run close to the deadline, so only the light workloads must complete.
        if (mode === "default" && (exceedsBudget || lines * entities <= 1250)) expect(verified.completed).toBe(!exceedsBudget);
        const samples: Sample[] = decode("TICK_SAMPLES ").flatMap(row => row.samples);
        expect(samples).toHaveLength(sampling.samples);
        expect(samples.every(s => s.gap === 1)).toBe(true);
        if (mode === "extended" || verified.completed) {
          expect(verified.completed).toBe(true);
          expect(samples.every(s => s.nativeCalls === lines / 5 && s.selectorCalls === lines / 5 * (1 + 2 * entities))).toBe(true);
        } else expect(verified.coreError).toMatch(mode === "guarded" ? /time budget exceeded/ : /(?:branch|time) budget exceeded/);
        expect(samples.every(s => s.totalMs === s.selectorMs! + s.nativeMs! + s.coreMs! + s.hostMs! + s.commitMs! && s.coreMs! >= 0 && s.hostMs! >= 0)).toBe(true);
        const metrics = Object.fromEntries(["totalMs", "selectorMs", "nativeMs", "coreMs", "hostMs", "commitMs", "intervalMs", "beforeNativeMs", "prepareMs", "routeMs", "executeNativeMs"].map(key => [key, stats(samples.map(s => s[key]!))]));
        const run = {id, lines, entities, sampling, startLoad, metrics, samples, verified};
        console.log(JSON.stringify({id, metrics, completed: verified.completed}));
        if (mode === "default") defaultBudget = run;
        if (mode !== "default" || modes.length === 1) {
          results.runs.push(mode === "extended" ? {...run, defaultBudget} : run);
          if (recording) writeFileSync(process.env.JE2BE_TICK_COST_OUTPUT!, JSON.stringify(results, null, 2) + "\n");
        }
      }
    }
    if (recording) {
      const offset = bds.log.length;
      bds.console(`scriptevent je2be:native-cost ${JSON.stringify({calls: 2000})}`);
      await bds.waitForLog(line => line.includes("NATIVE_COST "), 120000, "native cost");
      const line = bds.log.slice(offset).find(entry => entry.includes("NATIVE_COST "))!;
      const nativeCost = JSON.parse(line.slice(line.indexOf("NATIVE_COST ") + 12));
      expect(nativeCost.results.prefixed.successes).toBe(4000);
      expect(nativeCost.results.plain.successes).toBe(4000);
      Object.assign(results, {nativeCost});
    }
    results.warnings = bds.log.filter(line => /\b(?:WARN|ERROR)\].*?(?:watchdog|slow|spike)|\bERROR\].*\[Scripting\]/i.test(line));
    if (process.env.JE2BE_TICK_COST_OUTPUT) writeFileSync(process.env.JE2BE_TICK_COST_OUTPUT, JSON.stringify(results, null, 2) + "\n");
    expect(results.warnings.filter(line => /\bERROR\].*\[Scripting\]/i.test(line))).toEqual([]);
  } finally {
    try {
      if (bds) {
        if (recording) writeFileSync(process.env.JE2BE_TICK_COST_OUTPUT! + ".log", bds.log.filter(line => !line.includes("TICK_SAMPLES ")).join("\n") + "\n");
        await bds.stop();
      }
    } finally { rmSync(root, {recursive: true, force: true}); }
  }
}, 1_800_000);
