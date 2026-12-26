import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { GRAMMAR_NOT_INSTALLED, uninstalledGrammarWarning, VERSION_OUT_OF_RANGE } from "@je2be/converter";
import { nbt, readBedrockLevelDat, writeBedrockLevelDat } from "@je2be/core";
import { defaultExecutionBudget } from "@je2be/core/host";
import type { ActionResult, PlayerAction, SmokeClick, SmokeItem, SmokeStats, ProfileMode, TickProfile } from "../packages/bridge/src/probe-contract.ts";
import { verifyReuse } from "../packages/bridge/src/bedrock.ts";
import { installPackProbe } from "../packages/bridge/src/pack-probe.ts";
import { createSpawnedPlayerPack } from "../packages/bridge/src/simulated-player.ts";
import { paths, repoRoot } from "../packages/bridge/src/paths.ts";
import { ServerProcess } from "../packages/bridge/src/process.ts";
import { DirLock, freeUdpPort } from "../packages/bridge/src/resources.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";
import { isFailureReason, reasonOrigins, type FailureReason, type ReasonOrigin } from "../packages/runtime-host/src/probe/failure-reasons.ts";
import type { ReuseCounts } from "../packages/runtime-host/src/probe/reuse-compare.ts";
import {otherCpu, sampleCpu, type CpuSample, type OtherCpu} from "./other-cpu.ts";
import { failureCodes, installProbe, phases, repeatEvidence, type Counts, type Phase } from "./smoke-corpus-probe.ts";

interface FailureCount { events: number; lines: number }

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
    failedLines: Record<Phase, Record<string, Record<string, FailureCount>>>;
    /** The same failures by code and fixed reason (#1283). Absent from older reports. */
    failureReasons?: Record<Phase, Record<string, Partial<Record<FailureReason, FailureCount>>>>;
    tickTag: boolean | null;
    repeatObserved: boolean | null;
    /** Started functions, achieved advancements and runTick times of the window (#1300). Absent from older reports. */
    stats?: SmokeStats & {branchBudget: number} | null;
    /** `[je2be] slow tick` warnings: ticks that went over the time budget but committed. */
    slowTicks?: number;
    /** The run with a simulated player at the world spawn (handoff:worlds, #1300). */
    player?: PlayerObservation;
    /** JE2BE_VERIFY_REUSE=1 only (#1517): comparisons by kind up to the end of the run (null when BDS did not answer), and the mismatches. */
    reuse?: {counts: ReuseCounts | null; mismatches: string[]};
  } | null;
  /** The same world with a simulated player at its spawn (`--player`, #1302). */
  bedrockPlayer?: WorldResult["bedrock"];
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
  /** The operations of the run with `actions`, up to the one that stopped the runtime (#1520). */
  actions?: (ActionResult & {slowTicks: number; stopReason?: string})[];
  /** The probe reached the end of the operations. False when BDS died on the way. */
  actionsCompleted?: boolean;
  error?: string;
}
interface Work { map: number; archive: "ok" | "no_world" | "failed"; worlds: WorldResult[] }
export interface Report { schemaVersion: 1; ticks: number; works: Work[] }

/** The report code of a reason that no rule of the converter matches. */
export const UNCLASSIFIED = "UNCLASSIFIED";

const add = (counts: Counts, code: string, n = 1) => { counts[code] = (counts[code] ?? 0) + n; };
const byPhase = <T>(make: () => T): Record<Phase, T> => ({startup: make(), load: make(), tick: make()});

export type Observation = NonNullable<WorldResult["bedrock"]>;

/** Adds one `line` or `reason` record of the probe. Anything but fixed names and counts is ignored. */
export function recordFailure(result: Pick<Observation, "failedLines" | "failureReasons">, fields: readonly (string | undefined)[]): void {
  const [event, phase, ...rest] = fields;
  const [first, second, events, lines] = rest;
  if (!phases.includes(phase as Phase) || !/^\d+$/.test(events ?? "") || !/^\d+$/.test(lines ?? "")) return;
  const isCode = (value: string | undefined): value is string => failureCodes.some(code => code === value);
  let entry: FailureCount;
  if (event === "line" && /^\d+$/.test(first ?? "") && isCode(second)) {
    entry = (result.failedLines[phase as Phase][`fn-${first}`] ??= {})[second] ??= {events: 0, lines: 0};
  } else if (event === "reason" && isCode(first) && isFailureReason(second)) {
    result.failureReasons ??= byPhase(() => ({}));
    entry = (result.failureReasons[phase as Phase][first] ??= {})[second] ??= {events: 0, lines: 0};
  } else return;
  entry.events += Number(events);
  entry.lines += Number(lines);
}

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
 * right-clicks up to `player.clicks` interactions (#1300), then does `player.actions` in order (#1520). Pass only one of the two.
 * `profile` takes one measurement of tools/tick-profile.ts instead of the stage timing (#1443), and adds the CPU time that
 * other processes used in the window (#1560).
 */
export async function observe(world: string, bdsDir: string, ticks: number, player?: {clicks: number; actions?: PlayerAction[]}, profile?: ProfileMode): Promise<Observation & {profile?: TickProfile; otherCpu?: OtherCpu}> {
  const marker = installProbe(world, ticks, player && {name: simulatedPlayerName, ...player}, profile);
  // After the other probe, as BedrockServer does. The times of such a run are not the product's.
  const reuse = verifyReuse() ? {mismatch: marker + "reuse_mismatch ", counts: marker + "reuse_counts ", request: "je2be:reuse"} : undefined;
  if (reuse) installPackProbe(join(world, "behavior_packs", "je2be_init"), "reuse-check", reuse);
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
  const result: Observation & {profile?: TickProfile; otherCpu?: OtherCpu} = {
    loaded: false, packStarted: false, loadCompleted: false, observationCompleted: false, ticks: null, contentErrors: 0,
    errors: byPhase(() => ({})), failedLines: byPhase(() => ({})), failureReasons: byPhase(() => ({})), tickTag: null, repeatObserved: null, stats: null, slowTicks: 0,
    ...(player && {player: {spawned: false, inventory: null, candidates: null, clicks: [], clicksCompleted: false, ...(player.actions && {actions: [], actionsCompleted: false})}}),
    ...(reuse && {reuse: {counts: null, mismatches: []}}),
  };
  const seen = result.player;
  let phase: Phase = "startup";
  let end: number | undefined, profiled = "", slowSince = 0, stopReason: string | undefined;
  const proc = new ServerProcess("./bedrock_server", [], {cwd: bdsDir, env: {LD_LIBRARY_PATH: "."}, keepLine: line => line.includes(marker) && !line.includes(marker + "line ") && !line.includes(marker + "reason ")});
  let cpuStart: CpuSample | undefined;
  const cpuNow = () => sampleCpu([proc.pid, process.pid]);
  const cpuEnd = () => { const other = otherCpu(cpuStart, cpuNow()); if (other) result.otherCpu = other; };
  proc.onLine(line => {
    // The capacity is measured after the window.
    if (profile === "capacity" && line.includes(marker + "profile_done")) cpuEnd();
    // A mismatch may come at any time, also before the window.
    if (reuse && result.reuse) {
      const after = (key: string) => line.includes(key) ? line.slice(line.indexOf(key) + key.length) : undefined;
      const mismatch = after(reuse.mismatch), counts = after(reuse.counts);
      if (mismatch !== undefined) result.reuse.mismatches.push(mismatch);
      if (counts !== undefined) result.reuse.counts = JSON.parse(counts) as ReuseCounts;
    }
    // The profile follows the window.
    if (profile && line.includes(marker + "profile ")) profiled += line.slice(line.indexOf(marker) + marker.length + "profile ".length);
    if (seen && line.includes(marker)) {
      // The clicks follow the window.
      const rest = line.slice(line.indexOf(marker) + marker.length).trim();
      const [event, ...fields] = rest.split(" ");
      const json = fields.join(" ");
      if (event === "click_candidates") { seen.candidates = Number(fields[0]); seen.namedCandidates = Number(fields[1]); }
      if (event === "click") seen.clicks.push(JSON.parse(json) as SmokeClick);
      if (event === "click_error") seen.error = json;
      if (event === "click_done") seen.clicksCompleted = true;
      // A slow tick warns before the probe reports the action it belongs to.
      if (event === "action") { seen.actions?.push({...JSON.parse(json) as ActionResult, slowTicks: slowSince, ...(stopReason && {stopReason})}); slowSince = 0; }
      if (event === "action_error") seen.error = json;
      if (event === "action_done") seen.actionsCompleted = true;
      if (event === "inventory") seen.inventory = JSON.parse(json) as PlayerObservation["inventory"];
    }
    if (seen && line.includes("JE2BE_SIMULATED_PLAYER_READY")) seen.spawned = true;
    if (seen && line.includes("JE2BE_SIMULATED_PLAYER_FAILED")) seen.error ??= "simulated player failed to spawn";
    if (end !== undefined) {
      if (line.includes("[je2be] slow tick:")) slowSince++;
      stopReason ??= /\[je2be\] ((?:runtime|tick|advancement event) stopped: .*)/.exec(line)?.[1];
      return;
    }
    if (line.includes("[je2be] slow tick:")) result.slowTicks!++;
    if (/\]\s+Server started[.!]?\s*$/.test(line)) result.loaded = true;
    if (/^\[[^\]]+ ERROR\]\s+\[[^\]]+\]/.test(line) || /^\[[^\]]+\]\s*\[error\]/i.test(line)) result.contentErrors++;
    if (!line.includes(marker)) {
      if (line.includes("[je2be] function tag ") && line.includes(" skipped: missing ")) add(result.errors[phase], "TAG_MISSING_FUNCTION");
      if (/\[je2be\] (?:chain block .*: |.*unknown (?:head|command) outcome)/.test(line)) add(result.errors[phase], "CHAIN_DIAGNOSTIC");
      return;
    }
    const fields = line.slice(line.indexOf(marker) + marker.length).trim().split(" ");
    const [event, group, id, code] = fields;
    if (event === "stats") result.stats = {...JSON.parse(line.slice(line.indexOf(marker + "stats ") + marker.length + 6)) as SmokeStats, branchBudget: defaultExecutionBudget.branches};
    if (event === "repeat") result.repeatObserved = true;
    if (event === "startup") result.packStarted = true;
    if (event === "load" || event === "tick") phase = event;
    if (event === "tick") result.loadCompleted = true;
    if (event === "tick" && profile) cpuStart = cpuNow();
    if (event === "done" && profile) cpuEnd();
    if (event === "init_failed") add(result.errors[phase], "INITIALIZATION_FAILED");
    if (event === "tick_stopped") add(result.errors[phase], "TICK_STOPPED");
    recordFailure(result, fields);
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
    if (started && end !== undefined && player?.actions?.length) {
      // A tick can take half a second, and an action waits up to 200 ticks for chunks besides its own ticks.
      const ticks = player.actions.reduce((sum, action) => sum + action.ticks + (action.do === "stand" ? action.hold : 0) + 200, 0);
      await proc.waitFor(line => line.includes(marker + "action_done"), 60_000 + ticks * 500, "player actions").catch(() => {});
    }
    if (profile && end !== undefined) {
      await proc.waitFor(line => line.includes(marker + "profile_done"), 180_000, "tick profile").then(() => { result.profile = JSON.parse(profiled) as TickProfile; }, () => {});
    }
    if (reuse && started) {
      proc.write(`scriptevent ${reuse.request} counts`);
      await proc.waitFor(line => line.includes(reuse.counts), 30_000, "reuse counts").catch(() => {});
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

export function convert(source: string, output: string): Pick<WorldResult, "conversion" | "warnings"> {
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

export function compare(previous: Report, current: Report) {
  // Per-operation timing has hundreds of keys that differ in every run; report.json keeps it.
  const values = (report: Report) => new Map([...flatten(report.works)].filter(([key]) => !/\.stats\.(stages|hostByFunction)\./.test(key)));
  const before = values(previous);
  const after = values(current);
  const stable: string[] = [];
  const changed = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const prefix = key.split(".").slice(0, 4).join(".");
    const sum = /\.(warnings|errors|failedLines|failureReasons)\./.test(key);
    const measured = (report: Report) => {
      const [map, , world] = prefix.split(".");
      const row = report.works[Number(map)]?.worlds[Number(world)];
      const bedrock = key.split(".")[3] === "bedrockPlayer" ? row?.bedrockPlayer : row?.bedrock;
      // Reports older than #1283 did not count reasons.
      if (key.includes(".failureReasons.") && !bedrock?.failureReasons) return false;
      return key.includes(".warnings.") ? row?.warnings != null : bedrock?.observationCompleted === true;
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

/** Reasons without a report rule, by work: a converter defect to fix before the rest is read (#1301). */
function unclassifiedSummary(report: Report): string {
  const rows = report.works.map(({map, worlds}) => ({map, complete: worlds.length > 0 && worlds.every(world => world.warnings),
    n: worlds.reduce((sum, world) => sum + (world.warnings?.[UNCLASSIFIED] ?? 0), 0)}));
  const some = rows.filter(row => row.n).map(row => `作品 ${row.map}＝${row.n} 件`);
  const missing = rows.filter(row => !row.complete).map(row => row.map);
  return `分類できない警告（\`${UNCLASSIFIED}\`）：合計 ${rows.reduce((sum, row) => sum + row.n, 0)} 件${some.length ? `（${some.join("、")}）。変換レポートの規則を足す` : ""}。`
    + (missing.length ? `変換レポートのないワールドがある作品：${missing.join("、")}。` : "");
}

const originNames: Record<ReasonOrigin, string> = {
  java: "Java でも起きる", conversion: "BE・変換由来", observation: "観測の作り方による", undetermined: "理由だけでは決まらない",
};

/** Failures of all worlds by phase, code and reason, with the share that the reason table does not know (#1283). */
function reasonSummary(report: Report): string[] {
  const counts = new Map<string, FailureCount & {phase: Phase; code: string; reason: FailureReason}>();
  const all: FailureCount = {events: 0, lines: 0}, other: FailureCount = {events: 0, lines: 0};
  const byOrigin = new Map((Object.keys(originNames) as ReasonOrigin[]).map(origin => [origin, {events: 0, lines: 0}]));
  for (const {bedrock} of report.works.flatMap(work => work.worlds)) for (const phase of phases) {
    for (const [code, reasons] of Object.entries(bedrock?.failureReasons?.[phase] ?? {})) {
      for (const [reason, {events, lines}] of Object.entries(reasons) as [FailureReason, FailureCount][]) {
        const key = `${phase} ${code} ${reason}`;
        const entry = counts.get(key) ?? {phase, code, reason, events: 0, lines: 0};
        counts.set(key, entry);
        for (const sum of [entry, all, byOrigin.get(reasonOrigins[reason])!, ...reason === "other" ? [other] : []]) {
          sum.events += events; sum.lines += lines;
        }
      }
    }
  }
  const share = (part: number, whole: number) => `${part} / ${whole}（${whole ? (part / whole * 100).toFixed(1) + "%" : "—"}）`;
  return ["## 失敗の理由の分類", "", `分類の表にない理由（\`other\`）：失敗行 ${share(other.lines, all.lines)}、発生回数 ${share(other.events, all.events)}。`, "",
    "| 区分 | 失敗行 | 発生回数 |", "| --- | ---: | ---: |",
    ...[...byOrigin].map(([origin, {events, lines}]) => `| ${originNames[origin]} | ${lines} | ${events} |`), "",
    "| 区間 | コード | 分類 | 区分 | 失敗行 | 発生回数 |", "| --- | --- | --- | --- | ---: | ---: |",
    ...[...counts.values()].sort((a, b) => phases.indexOf(a.phase) - phases.indexOf(b.phase) || b.lines - a.lines || b.events - a.events)
      .map(({phase, code, reason, events, lines}) => `| ${phase} | ${code} | ${reason} | ${originNames[reasonOrigins[reason]]} | ${lines} | ${events} |`)];
}

type Observed = [name: string, label: string, bedrock: Observation];
function observations(report: Report): Observed[] {
  return report.works.flatMap(work => work.worlds.flatMap(({world, bedrock, bedrockPlayer}) => {
    const name = `${work.map} | ${world}`, runs: Observed[] = [];
    if (bedrock) runs.push([name, "なし", bedrock]);
    if (bedrockPlayer) runs.push([name, bedrockPlayer.player?.spawned ? "あり" : "あり（入れず）", bedrockPlayer]);
    return runs;
  }));
}

/** Time and calls per tick of each kind of host operation, largest first, and the rest of runTick (#1302). */
export function tickBreakdown(stats: SmokeStats): {name: string; ms: number; calls: number | null}[] {
  const ticks = stats.runTick.ticks, operations = new Map<string, [ms: number, calls: number]>();
  for (const [key, [ms, calls]] of Object.entries(stats.hostByFunction ?? {})) {
    const name = key.slice(key.indexOf(" ") + 1), sum = operations.get(name) ?? [0, 0];
    operations.set(name, [sum[0] + ms, sum[1] + calls]);
  }
  const top = Object.entries(stats.stages ?? {}).filter(([key]) => !key.includes(">")).reduce((n, [, [ms]]) => n + ms, 0);
  const host = [...operations.values()].reduce((n, [ms]) => n + ms, 0);
  return [...[...operations].sort(([, a], [, b]) => b[0] - a[0]).map(([name, [ms, calls]]) => ({name, ms: ms / ticks, calls: calls / ticks})),
    {name: "ホスト操作の外（解釈など）", ms: (top - host) / ticks, calls: null}];
}

/** Tick times of every run, and what the ticks of a run with a median over 50 ms spent their time on (#1302). */
function tickSummary(report: Report): string[] {
  const rows = ["## tick の所要時間", "", "ms。`runTick` は状態の保存を含まず、「保存まで」は `runTick` の始めから状態の保存の終わりまで。どちらも計時の費用を含む。開始した関数が少ない回の時間は、仕掛けが動いていないときの時間で、負荷の見込みにならない。", "",
    "| 作品 | ワールド | プレイヤー | 開始した関数 | tick 数 | runTick 中央値 / 95% / 最大 | 50 ms 超 | 保存まで 中央値 / 95% / 最大 | 50 ms 超 | TPS |",
    "| --- | --- | --- | ---: | ---: | --- | ---: | --- | ---: | ---: |"];
  const times = (t: SmokeStats["runTick"] | undefined) => t ? `${t.median ?? "—"} / ${t.p95 ?? "—"} / ${t.max ?? "—"} | ${t.over50}` : "— | —";
  const slow = [];
  for (const [name, label, {stats}] of observations(report)) {
    const tps = stats?.window && stats.window.ms > 0 ? (stats.window.ticks * 1000 / stats.window.ms).toFixed(1) : "—";
    rows.push(`| ${name} | ${label} | ${stats ? `${stats.started.tick} / ${stats.functions}` : "—"} | ${stats?.runTick.ticks ?? "—"} | ${times(stats?.runTick)} | ${times(stats?.withCommit)} | ${tps} |`);
    if (!stats || ((stats.withCommit ?? stats.runTick).median ?? 0) <= 50) continue;
    for (const {name: operation, ms, calls} of tickBreakdown(stats)) {
      if (ms >= 0.1) slow.push(`| ${name} | ${label} | ${operation} | ${ms.toFixed(1)} | ${calls?.toFixed(1) ?? "—"} |`);
    }
  }
  rows.push("", "### 中央値が 50 ms を超えた回の内訳", "");
  if (slow.length) rows.push("`runTick` の 1 tick あたりの平均。0.1 ms 未満の操作は省く。`runNative` はコマンドの委譲。", "",
    "| 作品 | ワールド | プレイヤー | 操作 | ms | 回 |", "| --- | --- | --- | --- | ---: | ---: |", ...slow);
  else rows.push("なし。");
  return rows;
}

const status = (value: boolean | null | undefined) => value == null ? "—" : value ? "1" : "0";
export function markdown(report: Report, comparison?: ReturnType<typeof compare>): string {
  const rows = ["# 配布マップ起動確認", "", unclassifiedSummary(report), "", `観測窓は load 後の ${report.ticks} tick。`, "",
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
        for (const [code, reasons] of Object.entries(bds.failureReasons?.[p] ?? {}).sort()) {
          const summary = Object.entries(reasons).sort().map(([reason, {events, lines}]) => `${reason}=${events}回/${lines}行`).join(", ");
          details.push(`| ${work.map} | ${row.world} | ${p} | 全体（${code}） | ${summary} |`);
        }
        for (const [fn, counts] of Object.entries(bds.failedLines[p]).sort()) {
          const summary = Object.entries(counts).sort().map(([code, {events, lines}]) => `${code}=${events}回/${lines}行`).join(", ");
          details.push(`| ${work.map} | ${row.world} | ${p} | ${fn} | ${summary} |`);
        }
      }
    }
  }
  rows.push("", ...tickSummary(report), "", ...reasonSummary(report));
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
    previous: {type: "string"}, player: {type: "boolean", default: false}, ticks: {type: "string", default: "600"}}});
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
  // Another worktree's servers would slow the ticks down. A server test that calls this tool holds the lock itself.
  const releaseServers = process.env.VITEST ? undefined : await acquireServerTestLock();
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
          const ok = converted.conversion === "ok", playerCopy = `${output}-player`;
          // observe moves the world away.
          if (ok && values.player) cpSync(output, playerCopy, {recursive: true});
          const bedrock = ok ? await observe(output, bdsDir, ticks) : null;
          const bedrockPlayer = ok && values.player ? await observe(playerCopy, bdsDir, ticks, {clicks: 0}) : null;
          work.worlds.push({world, ...converted, bedrock, ...(values.player && {bedrockPlayer})});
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
    releaseServers?.();
  }
}

if (import.meta.main) {
  main().catch(() => {
    console.error("計測ツールを完了できませんでした。入力・出力・サーバー資材・既存の計測を確認してください。");
    process.exitCode = 1;
  });
}
