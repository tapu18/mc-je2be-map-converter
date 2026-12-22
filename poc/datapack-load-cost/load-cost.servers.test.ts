import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, platform, release, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { loadDatapacks, RuntimeState, type Datapacks } from "@je2be/core/host";
import { writeInitPack } from "../../packages/converter/src/init-pack-writer.ts";
import { syntheticDatapacks, linesPerFunction, mix } from "./fixture.ts";

const MARK = "LOAD_COST ";
const LOADED = "[je2be] datapacks loaded: ";
const recording = process.env.JE2BE_LOAD_COST_OUTPUT;
const sizes = (process.env.JE2BE_LOAD_COST_LINES ?? "1000").split(",").map(Number);
const runs = Number(process.env.JE2BE_LOAD_COST_RUNS ?? 1);

// The probe entry imports the product modules in their own order and marks the gaps between them.
// Modules are compiled before any of them runs, so `start` is after every module, including datapacks.js, is parsed.
const probe = `
import "./mark-start.js";
import "./datapacks.js";
import "./mark-datapacks.js";
import "./main.js";
import { world, system } from "@minecraft/server";
const mark = (name, extra = {}) => console.warn(${JSON.stringify(MARK)} + JSON.stringify({mark: name, at: Date.now(), ...extra}));
mark("main");
world.afterEvents.worldLoad.subscribe(() => {
  mark("worldLoad");
  const id = system.runInterval(() => {
    // getScore throws until the runtime projects the fake player.
    const objective = world.scoreboard.getObjective("bench");
    const score = holder => { try { return objective?.getScore(holder); } catch { return undefined; } };
    const ticks = score("#ticks");
    if (ticks !== undefined && ticks >= 1) { mark("firstTick", {ticks, loaded: score("#loaded")}); system.clearRun(id); }
  }, 1);
});
`;
const markModule = (name: string) => `console.warn(${JSON.stringify(MARK)} + JSON.stringify({mark: ${JSON.stringify(name)}, at: Date.now()}));\n`;

/** Peak and current resident memory of the BDS process, from procfs. */
function memory(pid: number) {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const kb = (key: string) => Number(new RegExp(`^${key}:\\s+(\\d+) kB`, "m").exec(status)?.[1]) * 1024;
  return {rssBytes: kb("VmRSS"), peakRssBytes: kb("VmHWM")};
}

async function measure(lines: number) {
  const root = mkdtempSync(join(tmpdir(), "je2be-load-cost-"));
  try {
    const {converted, grammar, functions, perFunction} = await syntheticDatapacks(root, lines);
    expect(converted.report.diagnostics).toEqual([]);
    expect(converted.report.functions).toBe(functions);
    const data: Datapacks = {schemaVersion: 1, packs: converted.packs};
    const datapackData = JSON.stringify(data);
    // Same order of magnitude reference on Node V8, from a fresh parse like the module load.
    const nodeStart = performance.now();
    const state = new RuntimeState();
    loadDatapacks(state, JSON.parse(datapackData) as Datapacks);
    const nodeLoadMs = performance.now() - nodeStart;
    expect(state.functions.size).toBe(functions);
    // Lines decode on first use since #774; this is what loading cost before, and validates every line.
    const decodeStart = performance.now();
    for (const id of state.functions.keys()) state.functions.get(id);
    const nodeDecodeAllMs = performance.now() - decodeStart;
    const world = join(root, "world");
    writeInitPack(world, {objectives: [{objective: "bench", scores: []}], datapacks: data, nativeCommands: converted.nativeCommands});
    const pack = join(world, "behavior_packs", "je2be_init");
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules.find((module: {type: string}) => module.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    writeFileSync(join(pack, "scripts/probe.js"), probe);
    writeFileSync(join(pack, "scripts/mark-start.js"), markModule("start"));
    writeFileSync(join(pack, "scripts/mark-datapacks.js"), markModule("datapacks"));
    const bytes = Object.fromEntries(["datapacks.js", "data.js", "main.js"].map(file => [file, statSync(join(pack, "scripts", file)).size]));
    const results = [];
    for (let run = 0; run < runs; run++) {
      const launchedAt = Date.now();
      let bds: BedrockServer | undefined;
      let error: string | undefined;
      let log: readonly string[] = [];
      let mem: ReturnType<typeof memory> | undefined;
      try {
        bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false, bridgeReadyTimeoutMs: 600_000});
        await bds.waitForLog(line => line.includes(`${MARK}{"mark":"firstTick"`) || line.includes("[je2be] initialization failed") || line.includes("[je2be] tick stopped"), 600_000, "first runtime tick");
        mem = memory(bds.pid);
      } catch (e) {
        error = String(e);
      } finally {
        // Read after stopping so lines printed with or after the awaited one are kept.
        await bds?.stop();
        log = bds ? [...bds.log] : readFileSync(join(paths.servers, "bedrock-last.log"), "utf8").split("\n");
      }
      const marks = Object.fromEntries(log.filter(line => line.includes(MARK)).map(line => JSON.parse(line.slice(line.indexOf(MARK) + MARK.length))).map(entry => [entry.mark, entry]));
      const loadedLine = log.find(line => line.includes(LOADED));
      const loaded = loadedLine && /(\d+) functions in (\d+) ms/.exec(loadedLine);
      const at = (name: string) => marks[name]?.at as number | undefined;
      const gap = (from: string, to: string) => at(from) !== undefined && at(to) !== undefined ? at(to)! - at(from)! : undefined;
      results.push({
        run: run + 1, error,
        launchToStartMs: at("start") !== undefined ? at("start")! - launchedAt : undefined,
        datapacksEvaluateMs: gap("start", "datapacks"), mainEvaluateMs: gap("datapacks", "main"),
        mainToWorldLoadMs: gap("main", "worldLoad"), loadDatapacksMs: loaded ? Number(loaded[2]) : undefined,
        loadedFunctions: loaded ? Number(loaded[1]) : undefined, worldLoadToFirstTickMs: gap("worldLoad", "firstTick"),
        launchToFirstTickMs: at("firstTick") !== undefined ? at("firstTick")! - launchedAt : undefined,
        firstTick: marks.firstTick ? {ticks: marks.firstTick.ticks, loaded: marks.firstTick.loaded} : undefined,
        memory: mem,
        warnings: log.filter(line => /watchdog|memory|hang|spike|slow|out of|\bERROR\]|\[je2be\] (?:initialization failed|tick stopped)/i.test(line) && !line.includes(MARK)).map(line => line.slice(0, 400)),
      });
      console.log(JSON.stringify({lines, bytes: bytes["datapacks.js"], ...results.at(-1)}));
    }
    return {lines, functions, linesPerFunction: perFunction, grammar, bytes, convertedLines: Object.values(converted.packs[0]!.functions).flat().length, nodeLoadMs, nodeDecodeAllMs, runs: results};
  } finally { rmSync(root, {recursive: true, force: true}); }
}

it("loads a converted synthetic datapack bundle in BDS and reaches the first runtime tick", async () => {
  const servers = JSON.parse(readFileSync(new URL("../../tools/servers.json", import.meta.url), "utf8"));
  const record = {
    date: new Date().toISOString(),
    environment: {bedrock: servers.bedrock.version, scriptApi: SCRIPT_API_VERSION, node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryBytes: totalmem(), revision: execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim()},
    method: {linesPerFunction: "max(12, ceil(lines / 9000))", mix, timerResolutionMs: 1, watchdog: "BDS defaults (hang 10000 ms, memory warning 100 MB, memory limit 250 MB)"},
    sizes: [] as Awaited<ReturnType<typeof measure>>[],
  };
  for (const lines of sizes) {
    record.sizes.push(await measure(lines));
    if (recording) writeFileSync(recording, JSON.stringify(record, null, 2) + "\n");
  }
  if (!recording) {
    const [size] = record.sizes;
    for (const run of size!.runs) {
      expect(run.error).toBeUndefined();
      expect(run.loadedFunctions).toBe(size!.functions);
      expect(run.firstTick?.loaded).toBe(1);
      expect(run.datapacksEvaluateMs).toBeGreaterThanOrEqual(0);
      expect(run.warnings.filter(line => /\bERROR\]|initialization failed|tick stopped/.test(line))).toEqual([]);
    }
  }
}, 7_200_000);
