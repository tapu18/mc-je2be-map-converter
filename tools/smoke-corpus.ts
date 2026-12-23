import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { GRAMMAR_NOT_INSTALLED, uninstalledGrammarWarning, VERSION_OUT_OF_RANGE } from "@je2be/converter";
import { nbt, readBedrockLevelDat, writeBedrockLevelDat } from "@je2be/core";
import { defaultExecutionBudget } from "@je2be/core/host";
import type { SmokeClick, SmokeItem, SmokeStats } from "../packages/bridge/src/probe-contract.ts";
import { createSpawnedPlayerPack } from "../packages/bridge/src/simulated-player.ts";
import { paths, repoRoot } from "../packages/bridge/src/paths.ts";
import { ServerProcess } from "../packages/bridge/src/process.ts";
import { DirLock, freeUdpPort } from "../packages/bridge/src/resources.ts";
import { failureCodes, installProbe, phases, repeatEvidence, type Counts, type Phase } from "./smoke-corpus-probe.ts";

interface WorldResult {
  world: number;
  conversion: "ok" | "failed" | "missing_grammar" | "unsupported_version";
  warnings: Counts | null;
  bedrock: {
    loaded: boolean;
    packStarted: boolean;
    loadCompleted: boolean;
    observationCompleted: boolean;
    ticks: number | null;
    contentErrors: number;
    errors: Record<Phase, Counts>;
    failedLines: Record<Phase, Record<string, Record<string, {events: number; lines: number}>>>;
    tickTag: boolean | null;
    repeatObserved: boolean | null;
    /** Started functions, achieved advancements and runTick times of the window (#1300). Absent from older reports. */
    stats?: SmokeStats & {branchBudget: number} | null;
    /** `[je2be] slow tick` warnings: ticks that went over the time budget but committed. */
    slowTicks?: number;
    /** The run with a simulated player at the world spawn (handoff:worlds, #1300). */
    player?: PlayerObservation;
  } | null;
}
export interface PlayerObservation {
  spawned: boolean;
  /** At the end of the window. */
  inventory: {gameMode: string; items: SmokeItem[]} | null;
  /** Interactions of the player's dimension in the pack's saved entities. */
  candidates: number | null;
  /** Candidates with a tag that the condition of a right-click advancement names. */
  namedCandidates?: number;
  clicks: SmokeClick[];
  clicksCompleted: boolean;
  error?: string;
}
interface Work { map: number; archive: "ok" | "no_world" | "failed"; worlds: WorldResult[] }
interface Report { schemaVersion: 1; ticks: number; works: Work[] }

const add = (counts: Counts, code: string, n = 1) => { counts[code] = (counts[code] ?? 0) + n; };
const byPhase = <T>(make: () => T): Record<Phase, T> => ({startup: make(), load: make(), tick: make()});

export type Observation = NonNullable<WorldResult["bedrock"]>;

/** Copies the BDS files a smoke run needs into a new directory; worlds go to `<bdsDir>/worlds`. */
export function prepareBedrockDir(bdsDir: string): void {
  mkdirSync(bdsDir);
  for (const name of ["bedrock_server", "allowlist.json", "permissions.json", "config", "data", "definitions",
    "behavior_packs", "resource_packs", "packetlimitconfig.json", "profanity_filter.wlist"]) {
    const source = join(paths.bedrockServer, name);
    if (existsSync(source)) cpSync(source, join(bdsDir, basename(source)), {recursive: true});
  }
  mkdirSync(join(bdsDir, "worlds"));
}

const gameModes = ["Survival", "Creative", "Adventure"] as const;
export const simulatedPlayerName = "je2be_sim";

/**
 * Add a simulated player at the world spawn, in the world's game mode (#1300). GameTest needs the Beta APIs experiment,
 * which this copy of the world gets; the files handed out keep their own settings.
 */
function addSpawnedPlayer(world: string, dat: ReturnType<typeof readBedrockLevelDat>): void {
  const root = dat.root.tag.value;
  const int = (key: string) => Number(root.get(key)?.value ?? 0);
  const y = int("SpawnY");
  // 32767 is "find the ground"; the player starts high and falls, like a client that has not found it yet.
  const spawn = {x: int("SpawnX") + 0.5, y: y >= 32767 ? 320 : y, z: int("SpawnZ") + 0.5};
  const previous = root.get("experiments");
  const experiments = previous?.type === "compound" ? previous.value : new Map();
  for (const key of ["gametest", "experiments_ever_used", "saved_with_toggled_experiments"]) experiments.set(key, nbt.byte(1));
  root.set("experiments", nbt.compound(experiments));
  writeFileSync(join(world, "level.dat"), writeBedrockLevelDat(dat));
  const dir = join(world, "behavior_packs", "je2be_smoke_player");
  const ref = createSpawnedPlayerPack(dir, simulatedPlayerName, spawn, gameModes[int("GameType")] ?? "Survival");
  const refsPath = join(world, "world_behavior_packs.json");
  const refs = existsSync(refsPath) ? JSON.parse(readFileSync(refsPath, "utf8")) as unknown[] : [];
  writeFileSync(refsPath, JSON.stringify([...refs, ref], null, 2));
}

/**
 * Starts BDS on a converted world and watches the init pack, `#minecraft:load` and `ticks` ticks. Moves the world into bdsDir and deletes it.
 * With `player`, a simulated player joins at the world spawn; after the window the probe reports its inventory and
 * right-clicks up to `player.clicks` interactions (#1300).
 */
export async function observe(world: string, bdsDir: string, ticks: number, player?: {clicks: number}): Promise<Observation> {
  const marker = installProbe(world, ticks, player && {name: simulatedPlayerName, clicks: player.clicks});
  const dat = readBedrockLevelDat(readFileSync(join(world, "level.dat")));
  const allowCheats = dat.root.tag.value.get("cheatsEnabled")?.value === 1;
  if (player) addSpawnedPlayer(world, dat);
  const defaults = readFileSync(join(paths.bedrockServer, "server.properties"), "utf8");
  const options = {
    "level-name": "smoke",
    "allow-cheats": String(allowCheats),
    "online-mode": "true",
    "allow-list": "true",
    "enable-lan-visibility": "false",
    "content-log-console-output-enabled": "true",
    "content-log-file-enabled": "false",
    "content-log-level": "info",
    "server-port": await freeUdpPort("udp4"),
    "server-portv6": await freeUdpPort("udp6"),
    "transport": "raknet",
  };
  writeFileSync(join(bdsDir, "server.properties"), defaults.split(/\r?\n/).filter(line => !Object.hasOwn(options, line.split("=")[0]!))
    .concat(Object.entries(options).map(([key, value]) => `${key}=${value}`)).join("\n"));
  const installed = join(bdsDir, "worlds", "smoke");
  renameSync(world, installed);
  const result: NonNullable<WorldResult["bedrock"]> = {
    loaded: false, packStarted: false, loadCompleted: false, observationCompleted: false, ticks: null, contentErrors: 0,
    errors: byPhase(() => ({})), failedLines: byPhase(() => ({})), tickTag: null, repeatObserved: null, stats: null, slowTicks: 0,
    ...(player && {player: {spawned: false, inventory: null, candidates: null, clicks: [], clicksCompleted: false}}),
  };
  const seen = result.player;
  let phase: Phase = "startup";
  let end: number | undefined;
  const proc = new ServerProcess("./bedrock_server", [], {cwd: bdsDir, env: {LD_LIBRARY_PATH: "."}, keepLine: line => line.includes(marker) && !line.includes(marker + "line ")});
  proc.onLine(line => {
    if (seen && line.includes(marker)) {
      // The clicks follow the window.
      const rest = line.slice(line.indexOf(marker) + marker.length).trim();
      const [event, ...fields] = rest.split(" ");
      const json = fields.join(" ");
      if (event === "click_candidates") { seen.candidates = Number(fields[0]); seen.namedCandidates = Number(fields[1]); }
      if (event === "click") seen.clicks.push(JSON.parse(json) as SmokeClick);
      if (event === "click_error") seen.error = json;
      if (event === "click_done") seen.clicksCompleted = true;
      if (event === "inventory") seen.inventory = JSON.parse(json) as PlayerObservation["inventory"];
    }
    if (seen && line.includes("JE2BE_SIMULATED_PLAYER_READY")) seen.spawned = true;
    if (seen && line.includes("JE2BE_SIMULATED_PLAYER_FAILED")) seen.error ??= "simulated player failed to spawn";
    if (end !== undefined) return;
    if (line.includes("[je2be] slow tick:")) result.slowTicks!++;
    if (/\]\s+Server started[.!]?\s*$/.test(line)) result.loaded = true;
    if (/^\[[^\]]+ ERROR\]\s+\[[^\]]+\]/.test(line) || /^\[[^\]]+\]\s*\[error\]/i.test(line)) result.contentErrors++;
    if (!line.includes(marker)) {
      if (line.includes("[je2be] function tag ") && line.includes(" skipped: missing ")) add(result.errors[phase], "TAG_MISSING_FUNCTION");
      if (/\[je2be\] (?:chain block .*: |.*unknown (?:head|command) outcome)/.test(line)) add(result.errors[phase], "CHAIN_DIAGNOSTIC");
      return;
    }
    const [event, group, id, code, n, lines] = line.slice(line.indexOf(marker) + marker.length).trim().split(" ");
    if (event === "stats") result.stats = {...JSON.parse(line.slice(line.indexOf(marker + "stats ") + marker.length + 6)) as SmokeStats, branchBudget: defaultExecutionBudget.branches};
    if (event === "repeat") result.repeatObserved = true;
    if (event === "startup") result.packStarted = true;
    if (event === "load" || event === "tick") phase = event;
    if (event === "tick") result.loadCompleted = true;
    if (event === "init_failed") add(result.errors[phase], "INITIALIZATION_FAILED");
    if (event === "tick_stopped") add(result.errors[phase], "TICK_STOPPED");
    if (event === "line" && phases.includes(group as Phase) && /^\d+$/.test(id ?? "")
        && failureCodes.some(value => value === code) && /^\d+$/.test(n ?? "") && /^\d+$/.test(lines ?? "")) {
      const counts = result.failedLines[group as Phase][`fn-${id}`] ??= {};
      const entry = counts[code!] ??= {events: 0, lines: 0};
      entry.events += Number(n);
      entry.lines += Number(lines);
    }
    if (event === "done" && /^\d+$/.test(group ?? "") && /^[01]$/.test(id ?? "") && /^\d+$/.test(code ?? "")) {
      result.ticks = Number(group);
      result.observationCompleted = result.ticks === ticks;
      result.tickTag = id === "1";
      result.repeatObserved ??= result.observationCompleted ? false : null;
      end = Number(code);
    }
  });
  try {
    const started = await proc.waitFor(line => line.endsWith(marker + "startup"), 120_000, "pack startup").then(() => true, () => false);
    if (started) await proc.waitFor(line => line.includes(marker + "done "), 120_000 + ticks * 200, "smoke cutoff").catch(() => {});
    // Each click waits at most about 110 ticks.
    if (started && end !== undefined && player?.clicks && seen?.inventory) {
      await proc.waitFor(line => line.includes(marker + "click_done"), 30_000 + player.clicks * 10_000, "smoke clicks").catch(() => {});
    }
  } finally {
    proc.write("stop");
    const kill = setTimeout(() => proc.kill(), 30_000);
    await proc.exited;
    clearTimeout(kill);
    if (end !== undefined) {
      try {
        // A positive LastExecution is evidence. The WAL alone cannot exclude execution.
        if (repeatEvidence(join(installed, "db"), end)) result.repeatObserved = true;
      } catch { /* unavailable evidence remains null */ }
    }
    rmSync(installed, {recursive: true, force: true});
  }
  return result;
}

function convert(source: string, output: string): Pick<WorldResult, "conversion" | "warnings"> {
  try {
    execFileSync(process.execPath, [join(repoRoot, "packages/converter/src/cli.ts"), "convert", source, "--out", output], {
      stdio: ["ignore", "ignore", "pipe"], timeout: 660_000, maxBuffer: 8 * 1024 * 1024,
      env: {...process.env, JAVA_TOOL_OPTIONS: "-Xmx2g", JDK_JAVA_OPTIONS: "", _JAVA_OPTIONS: ""},
    });
    const warnings: Counts = {};
    const report = JSON.parse(readFileSync(output + ".report.json", "utf8")) as {warnings: {code: string}[]};
    for (const {code} of report.warnings) add(warnings, code);
    return {conversion: "ok", warnings};
  } catch (error) {
    const stderr = String((error as {stderr?: Buffer}).stderr ?? "");
    const conversion = stderr.includes(GRAMMAR_NOT_INSTALLED) ? "missing_grammar" : stderr.includes(VERSION_OUT_OF_RANGE) ? "unsupported_version" : "failed";
    return {conversion, warnings: null};
  }
}

function flatten(value: unknown, parent = "", out = new Map<string, string | boolean | number | null>()) {
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") out.set(parent, value);
  else if (value && typeof value === "object") {
    const entries = Object.entries(value);
    for (const [key, child] of entries) flatten(child, parent ? `${parent}.${key}` : key, out);
  }
  return out;
}

function compare(previous: Report, current: Report) {
  const before = flatten(previous.works);
  const after = flatten(current.works);
  const stable: string[] = [];
  const changed = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const prefix = key.split(".").slice(0, 4).join(".");
    const sum = /\.(warnings|errors|failedLines)\./.test(key);
    const measured = (report: Report) => {
      const [, map, , world] = prefix.split(".");
      const row = report.works[Number(map)]?.worlds[Number(world)];
      return key.includes(".warnings.") ? row?.warnings != null : row?.bedrock?.observationCompleted === true;
    };
    const a = before.get(key) ?? (sum && typeof after.get(key) === "number" && measured(previous) ? 0 : before.get(key));
    const b = after.get(key) ?? (sum && typeof before.get(key) === "number" && measured(current) ? 0 : after.get(key));
    if (a === b) stable.push(key);
    else changed.push({key, before: a ?? null, after: b ?? null,
      delta: typeof a === "number" && typeof b === "number" ? b - a : null});
  }
  return {stable, changed};
}

const total = (counts: Counts) => Object.values(counts).reduce((a, b) => a + b, 0);
const codes = (counts: Counts | null) => counts ? Object.entries(counts).sort().map(([code, n]) => `${code}=${n}`).join(", ") || "0" : "—";
function failedLines(groups: Record<string, Record<string, {lines: number}>>): number {
  return Object.values(groups).flatMap(group => Object.values(group)).reduce((n, item) => n + item.lines, 0);
}

const status = (value: boolean | null | undefined) => value == null ? "—" : value ? "1" : "0";
function markdown(report: Report, comparison?: ReturnType<typeof compare>): string {
  const rows = ["# 配布マップ起動確認", "", `観測窓は load 後の ${report.ticks} tick。`, "",
    "| 作品 | ワールド | 変換 | 警告 | BDS | パック | load | tick 数 | 完走 | コンテンツエラー | load 失敗行 | tick 失敗行 | tick タグ | リピート |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"];
  const details = [];
  for (const work of report.works) {
    if (!work.worlds.length) rows.push(`| ${work.map} | — | ${work.archive} | — | — | — | — | — | — | — | — | — | — | — |`);
    for (const row of work.worlds) {
      const bds = row.bedrock;
      rows.push(`| ${work.map} | ${row.world} | ${row.conversion} | ${row.warnings ? total(row.warnings) : "—"} | ${status(bds?.loaded)} | ${status(bds?.packStarted)} | ${status(bds?.loadCompleted)} | ${bds?.ticks ?? "—"} | ${status(bds?.observationCompleted)} | ${bds?.contentErrors ?? "—"} | ${bds ? failedLines(bds.failedLines.load) : "—"} | ${bds ? failedLines(bds.failedLines.tick) : "—"} | ${status(bds?.tickTag)} | ${status(bds?.repeatObserved)} |`);
      details.push(`| ${work.map} | ${row.world} | conversion | — | ${codes(row.warnings)} |`);
      if (!bds) continue;
      for (const p of phases) {
        details.push(`| ${work.map} | ${row.world} | ${p} | — | ${codes(bds.errors[p])} |`);
        for (const [fn, counts] of Object.entries(bds.failedLines[p]).sort()) {
          const summary = Object.entries(counts).sort().map(([code, {events, lines}]) => `${code}=${events}回/${lines}行`).join(", ");
          details.push(`| ${work.map} | ${row.world} | ${p} | ${fn} | ${summary} |`);
        }
      }
    }
  }
  rows.push("", "| 作品 | ワールド | 区間 | 関数 | コード別件数 |", "| --- | --- | --- | --- | --- |", ...details);
  if (comparison) {
    rows.push("", `前回から一致した項目 ${comparison.stable.length} 件、変化した項目 ${comparison.changed.length} 件。`, "",
      "| 項目 | 前回 | 今回 | 増減 |", "| --- | --- | --- | --- |");
    for (const {key, before, after, delta} of comparison.changed) rows.push(`| ${key} | ${before ?? "—"} | ${after ?? "—"} | ${delta ?? "—"} |`);
  }
  return rows.join("\n") + "\n";
}

async function main() {
  const {values} = parseArgs({options: {input: {type: "string", default: "sample-map"}, out: {type: "string"},
    previous: {type: "string"}, ticks: {type: "string", default: "600"}}});
  const ticks = Number(values.ticks);
  if (!values.out || !/^\d+$/.test(values.ticks) || ticks < 1 || ticks > 72_000) throw Error("invalid options");
  const input = realpathSync(values.input);
  const requested = resolve(values.out);
  const out = join(realpathSync(dirname(requested)), basename(requested));
  const relation = relative(input, out);
  if (!isAbsolute(relation) && relation !== ".." && !relation.startsWith(".." + sep)) throw Error("output overlaps input");
  const files = readdirSync(input).filter(name => name.endsWith(".zip")).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  if (!files.length) throw Error("no inputs");
  const previous = values.previous ? JSON.parse(readFileSync(values.previous, "utf8")) as Report : undefined;
  if (previous && (previous.schemaVersion !== 1 || previous.ticks !== ticks || previous.works.length !== files.length)) throw Error("incompatible previous run");
  const uninstalled = uninstalledGrammarWarning();
  if (uninstalled) console.error(uninstalled);
  const bdsLock = new DirLock(paths.bedrockServer);
  bdsLock.acquire();
  const temp = mkdtempSync(join(tmpdir(), "je2be-smoke-"));
  try {
    mkdirSync(out, {mode: 0o700});
    const bdsDir = join(temp, "bds");
    prepareBedrockDir(bdsDir);
    const report: Report = {schemaVersion: 1, ticks, works: []};
    const save = (name: string, content: string) => {
      const path = join(out, name);
      writeFileSync(path + ".tmp", content, {mode: 0o600});
      renameSync(path + ".tmp", path);
    };
    for (const [map, name] of files.entries()) {
      const dir = join(temp, "map");
      const sources = join(dir, "sources");
      mkdirSync(sources, {recursive: true});
      const work: Work = {map, archive: "ok", worlds: []};
      try {
        execFileSync("python3", ["-I", join(repoRoot, "scripts/extract_smoke_worlds.py"), join(input, name), sources],
          {stdio: "ignore", timeout: 180_000});
      } catch {
        work.archive = "failed";
      }
      if (work.archive === "ok") {
        const worlds = readdirSync(sources).map(Number).sort((a, b) => a - b);
        if (!worlds.length) work.archive = "no_world";
        for (const world of worlds) {
          const output = join(dir, `bedrock-${world}`);
          const converted = convert(join(sources, String(world)), output);
          const bedrock = converted.conversion === "ok" ? await observe(output, bdsDir, ticks) : null;
          work.worlds.push({world, ...converted, bedrock});
        }
      }
      rmSync(dir, {recursive: true, force: true});
      report.works.push(work);
      save("progress.json", JSON.stringify(report, null, 2) + "\n");
      console.log(`map-${map}: ${work.worlds.length} world(s)`);
    }
    const comparison = previous ? compare(previous, report) : undefined;
    save("report.json", JSON.stringify({...report, ...(comparison && {comparison})}, null, 2) + "\n");
    save("report.md", markdown(report, comparison));
    rmSync(join(out, "progress.json"));
  } finally {
    rmSync(temp, {recursive: true, force: true});
    bdsLock.release();
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error("計測ツールを完了できませんでした。入力・出力・サーバー資材・既存の計測を確認してください。");
    process.exitCode = 1;
  });
}
