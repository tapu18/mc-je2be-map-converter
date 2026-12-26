// 代表マップを組み立て、初期状態を変換して同じ操作を両版で再現する。
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MappingTables } from "@je2be/core";
import { INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar, type ChainHazard, type ReportWarning } from "@je2be/converter";
import { BedrockServer, skipLines, verifyReuse } from "../bedrock.ts";
import { JavaServer } from "../java.ts";
import { repoRoot } from "../paths.ts";
import { bedrockButton, geyserBlockMapper, javaButton, renameJavaWorld, type PlaytestButton, type PlaytestStep } from "../playtest.ts";
import { waitBedrockTicks } from "../poc-kit.ts";
import { rewriteResources } from "../rewrite-resources.ts";
import { addRuntimeProbe, probeStorage, probeTickCost, type RuntimeProbeOptions, type TickCostSamples } from "../runtime-probe.ts";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../simulated-player.ts";
import { assessComparison } from "../scenario/compare.ts";
import { loadScenarioDatapack, startScenarioJava } from "../scenario/datapack.ts";
import { minimalBlockMapper } from "../scenario/normalize.ts";
import { javaAction, javaTicks, observeBedrock, observeJava } from "../scenario/run.ts";
import type { NormalizedState, Observe, ScenarioCommandBlock, ScenarioDatapack, Vec3 } from "../scenario/types.ts";

export interface Checkpoint {
  id: string;
  observe: Observe;
  required: string[];
  /**
   * 比較で差分として扱わない観測パスと理由。必須観測には指定できない。
   * BE で tick を止められないなど、測り方で決まる値に限る。
   */
  known?: Record<string, string>;
  /** 検証パックの共通観測にない値を区画で追加する。 */
  extra?: {
    java: (server: JavaServer) => Promise<Partial<NormalizedState>>;
    bedrock: (server: BedrockServer) => Promise<Partial<NormalizedState>>;
  };
}

type PlayerInput = { java: (server: JavaServer) => Promise<void>; bedrock: (server: BedrockServer) => Promise<void> };

type Step =
  | PlaytestStep
  | { ticks: number }
  | { restart: true }
  | { checkpoint: Checkpoint }
  | { input: PlayerInput };

export interface Section {
  id: string;
  bounds: { from: Vec3; to: Vec3 };
  setup: string[];
  datapack?: ScenarioDatapack;
  commandBlocks: ScenarioCommandBlock[];
  buttons: PlaytestButton[];
  /** 入室時に試験プレイヤーを準備する。生成ワールドには反映しない。 */
  prepare?: PlayerInput;
  start: Checkpoint;
  steps: Step[];
  finish: Checkpoint;
  bedrockPending?: string;
}

export interface RepresentativeMap {
  /** プレイヤー操作が必要な区画では承認済み Carpet を使う (#458)。 */
  carpet?: boolean;
  players?: string[];
  spawn: Vec3;
  setup: string[];
  sections: Section[];
}

type Reading = { id: string; state: NormalizedState };

function validate(map: RepresentativeMap): void {
  if (!map.sections.length || new Set(map.sections.map((s) => s.id)).size !== map.sections.length) {
    throw new Error("区画 ID は重複なく1つ以上指定してください");
  }
  if (map.players?.length && !map.carpet) throw new Error("試験プレイヤーには Carpet が必要です");
  const loaded = ([x, y, z]: Vec3) => [x, y, z].every(Number.isInteger) && x >= 0 && x <= 63 && z >= 0 && z <= 63 && y >= -64 && y <= 319;
  if (!loaded(map.spawn)) throw new Error("スポーン位置が読み込み範囲外です");
  for (const [index, section] of map.sections.entries()) {
    const { from, to } = section.bounds;
    if (!loaded(from) || !loaded(to) || from.some((v, i) => v > to[i]!)) {
      throw new Error(`${section.id}: 区画の範囲が不正です`);
    }
    if (map.sections.slice(0, index).some(({ bounds: b }) => from.every((v, i) => v <= b.to[i]! && to[i]! >= b.from[i]!))) {
      throw new Error(`${section.id}: 区画の範囲が重なっています`);
    }
    const positions = [...section.commandBlocks, ...section.buttons].map((b) => b.pos);
    if (new Set(positions.map(String)).size !== positions.length ||
        positions.some((p) => !loaded(p) || p.some((v, i) => v < from[i]! || v > to[i]!))) {
      throw new Error(`${section.id}: コマンドブロックまたはボタンの配置が不正です`);
    }
    const checkpoints = [section.start, ...section.steps.flatMap((s) => "checkpoint" in s ? [s.checkpoint] : []), section.finish];
    if (new Set(checkpoints.map((c) => c.id)).size !== checkpoints.length ||
        checkpoints.some((c) => !c.id.trim() || !c.required.length || c.required.some((p) => !p.trim()) || new Set(c.required).size !== c.required.length)) {
      throw new Error(`${section.id}: 観測 ID と必須観測パスを重複なく指定してください`);
    }
    for (const c of checkpoints) {
      for (const [path, reason] of Object.entries(c.known ?? {})) {
        if (!path.trim() || !reason.trim() || c.required.some((r) => path === r || path.startsWith(r + ".") || r.startsWith(path + "."))) {
          throw new Error(`${section.id}: ${c.id} の既知の差分は必須観測以外のパスと理由で指定してください (${path})`);
        }
      }
    }
    for (const step of section.steps) {
      if ("ticks" in step && (!Number.isSafeInteger(step.ticks) || step.ticks < 1)) {
        throw new Error(`${section.id}: 待ち tick 数が不正です`);
      }
      if ("button" in step && !section.buttons.some((b) => b.pos.join() === step.button.pos.join() && b.facing === step.button.facing)) {
        throw new Error(`${section.id}: 未配置のボタンを押そうとしています`);
      }
    }
    if (section.bedrockPending !== undefined && !section.bedrockPending.trim()) {
      throw new Error(`${section.id}: BE 未実行の理由を指定してください`);
    }
  }
}

function collectDatapack(sections: Section[]): ScenarioDatapack {
  const advancements: NonNullable<ScenarioDatapack["advancements"]> = Object.create(null);
  const lootTables: NonNullable<ScenarioDatapack["lootTables"]> = Object.create(null);
  const functions: ScenarioDatapack["functions"] = Object.create(null);
  const functionTags: NonNullable<ScenarioDatapack["functionTags"]> = Object.create(null);
  for (const { id, datapack } of sections) {
    for (const [name, value] of Object.entries(datapack?.advancements ?? {})) {
      if (Object.hasOwn(advancements, name)) throw new Error(`${id}: 進捗 ID が重複しています (${name})`);
      advancements[name] = value;
    }
    for (const [name, table] of Object.entries(datapack?.lootTables ?? {})) {
      if (Object.hasOwn(lootTables, name)) throw new Error(`${id}: ルートテーブル ID が重複しています (${name})`);
      lootTables[name] = table;
    }
    for (const [name, lines] of Object.entries(datapack?.functions ?? {})) {
      if (Object.hasOwn(functions, name)) throw new Error(`${id}: 関数 ID が重複しています (${name})`);
      functions[name] = lines;
    }
    for (const [name, tag] of Object.entries(datapack?.functionTags ?? {})) {
      const previous = functionTags[name];
      if (previous && (previous.replace || tag.replace)) throw new Error(`${id}: 上書きする関数タグが重複しています (${name})`);
      functionTags[name] = previous ? { values: [...previous.values, ...tag.values] } : tag;
    }
  }
  return { functions, functionTags, advancements, lootTables };
}

interface Driver {
  setButton: (button: PlaytestButton, pressed: boolean) => Promise<void>;
  wait: (ticks: number) => Promise<void>;
  restart: () => Promise<void>;
  input: (step: Extract<Step, { input: unknown }>["input"]) => Promise<void>;
  read: (checkpoint: Checkpoint) => Promise<NormalizedState>;
}

async function play(section: Section, driver: Driver): Promise<Reading[]> {
  const readings: Reading[] = [];
  const record = async (checkpoint: Checkpoint) => {
    readings.push({ id: checkpoint.id, state: await driver.read(checkpoint) });
  };
  if (section.prepare) await driver.input(section.prepare);
  await record(section.start);
  for (const step of section.steps) {
    if ("button" in step) {
      // Setting a powered block state can leave the button powered indefinitely.
      await driver.setButton(step.button, true);
      await driver.wait(step.ticks);
      await driver.setButton(step.button, false);
    } else if ("ticks" in step) await driver.wait(step.ticks);
    else if ("restart" in step) await driver.restart();
    else if ("input" in step) await driver.input(step.input);
    else await record(step.checkpoint);
  }
  await record(section.finish);
  return readings;
}

/**
 * どの代表マップにも入れる初期設定。区画は敵対モブも時刻も使わない。
 * 通しの Java では区画6の途中でスケルトンが偽プレイヤーを射殺した（#420）。実クライアントの通しプレイ（#421）でも、
 * クリーパーによる装置の破壊や死亡を防ぐため、変換後のワールドに残す（#806）。昼に固定して暗さによる湧きと夜も避ける。
 */
export const mapRules = ["gamerule minecraft:spawn_mobs false", "gamerule minecraft:advance_time false", "time set noon"];

/** マップの初期状態を組み、保存して、変換の入力として写す。録画（recordJava）と取込用の出力（exportRepresentativeMap）で同じ入力にする。 */
async function buildJavaWorld(java: JavaServer, map: RepresentativeMap, datapack: ScenarioDatapack, source: string, log: string[]): Promise<void> {
  await java.exec("tick freeze");
  for (const name of map.players ?? []) await java.spawnFakePlayer(name, map.spawn);
  await javaAction(java, { run: `setworldspawn ${map.spawn.join(" ")}` }, log);
  for (const run of [...mapRules, ...map.setup, ...map.sections.flatMap((s) => s.setup)]) await javaAction(java, { run }, log);
  await loadScenarioDatapack(java, datapack, log);
  for (const section of map.sections) {
    if (section.commandBlocks.length) await javaAction(java, { commandBlocks: section.commandBlocks }, log);
    for (const button of section.buttons) {
      await javaAction(java, { run: `setblock ${button.pos.join(" ")} ${javaButton(button, false)}` }, log);
    }
  }
  await java.dump({});
  cpSync(java.worldDirectory, source, { recursive: true });
}

const startMapJava = (map: RepresentativeMap, datapack: ScenarioDatapack) =>
  startScenarioJava(datapack, undefined, map.carpet ? JavaServer.startCarpet : JavaServer.start);

async function recordJava(map: RepresentativeMap, source: string, datapack: ScenarioDatapack) {
  const log: string[] = [];
  const sections: { id: string; checkpoints: Reading[] }[] = [];
  let java = await startMapJava(map, datapack);
  try {
    await buildJavaWorld(java, map, datapack, source, log);

    const driver: Driver = {
      setButton: (button, pressed) => javaAction(java, { run: `setblock ${button.pos.join(" ")} ${javaButton(button, pressed)}` }, log),
      wait: (ticks) => javaTicks(java, ticks),
      restart: async () => {
        java = await java.restart();
        await java.exec("tick freeze");
        for (const name of map.players ?? []) await java.spawnFakePlayer(name, map.spawn);
      },
      input: (input) => input.java(java),
      read: async (checkpoint) => ({
        ...await observeJava(java, checkpoint.observe, log),
        ...await checkpoint.extra?.java(java),
      }),
    };
    for (const section of map.sections) sections.push({ id: section.id, checkpoints: await play(section, driver) });
    return sections;
  } finally {
    await java.stop();
  }
}

/** 変換レポート（`<出力>.report.json`）の要約。#420 の照合で、残った差分を事前の警告と突き合わせる。 */
export interface ConversionReportSummary {
  path: string;
  status: string;
  warnings: number;
  /** 警告コードごとの件数（コード順） */
  codes: Record<string, number>;
  /** 分類できなかった警告。0 件でなければ変換レポートの規則を足す */
  unclassified: ReportWarning[];
  hazards: ChainHazard[];
}

export function summarizeConversionReport(path: string): ConversionReportSummary {
  const report = JSON.parse(readFileSync(path, "utf8")) as { status: string; warnings: ReportWarning[]; commands?: { hazards?: ChainHazard[] } };
  const codes: Record<string, number> = {};
  for (const { code } of [...report.warnings].sort((a, b) => a.code < b.code ? -1 : a.code > b.code ? 1 : 0)) codes[code] = (codes[code] ?? 0) + 1;
  return {
    path, status: report.status, warnings: report.warnings.length, codes,
    unclassified: report.warnings.filter((w) => w.code === "UNCLASSIFIED"),
    hazards: report.commands?.hazards ?? [],
  };
}

/** 区画を操作した間のランタイムの tick ごとの費用（ms、Date.now() の 1 ms 分解能）。 */
export interface TickCost {
  ticks: number;
  /** runTick（ランタイムのコマンド実行） */
  runMs: Stats;
  /** commitState（状態の保存） */
  commitMs: Stats;
  /** tick の開始間隔。0.05 s を超えた分は実時間の進行の遅れ */
  intervalMs: Stats;
  /** 区画の終わりの動的プロパティの合計バイト数とキー数 */
  propertyBytes: number;
  propertyKeys: number;
  /** tick ごとの消費（コマンドブロックからの起動を含む）と、1回の実行の最大の分岐数（上限 10,000 と比べる値。#1135） */
  instructions: Stats;
  branches: Stats;
  maxBranches: Stats;
  /** runTick 内のセッションの各段階（呼び出し経路）の tick あたりの時間（ms、内側を含む）と呼び出し回数（#770） */
  stages: Record<string, { ms: number; calls: number }>;
}
type Stats = { mean: number; p50: number; p95: number; max: number; total: number };

function stats(values: number[]): Stats {
  const sorted = [...values].sort((a, b) => a - b);
  const total = values.reduce((a, b) => a + b, 0);
  const rank = (q: number) => sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? 0;
  return { mean: values.length ? Math.round(total / values.length * 100) / 100 : 0, p50: rank(0.5), p95: rank(0.95), max: sorted.at(-1) ?? 0, total };
}

function perTickStages(parts: TickCostSamples[], ticks: number): TickCost["stages"] {
  const totals = new Map<string, [number, number]>();
  for (const { stages } of parts) for (const [key, [ms, calls]] of Object.entries(stages ?? {})) {
    const total = totals.get(key) ?? [0, 0];
    totals.set(key, [total[0] + ms, total[1] + calls]);
  }
  const round = (value: number) => Math.round(value / ticks * 100) / 100;
  return Object.fromEntries([...totals].sort(([a], [b]) => a.localeCompare(b)).map(([key, [ms, calls]]) => [key, { ms: round(ms), calls: round(calls) }]));
}

/** 再起動で途切れた区間は、開始間隔を区間の中だけで数える。 */
export function summarizeTickCost(parts: TickCostSamples[]): TickCost {
  const samples = parts.flatMap((p) => p.samples);
  const intervals = parts.flatMap(({ samples }) => samples.slice(1).map(([start], i) => start - samples[i]![0]));
  const last = parts.at(-1);
  return {
    ticks: samples.length,
    runMs: stats(samples.map((s) => s[1])), commitMs: stats(samples.map((s) => s[2])), intervalMs: stats(intervals),
    instructions: stats(samples.map((s) => s[3])), branches: stats(samples.map((s) => s[4])), maxBranches: stats(samples.map((s) => s[5])),
    propertyBytes: last?.propertyBytes ?? 0, propertyKeys: last?.propertyKeys ?? 0,
    stages: perTickStages(parts, samples.length),
  };
}

/**
 * BDS は実時間で tick が進むため、通しで数分動かすと試験用プレイヤーの近くに敵対モブが湧く（#733 の実測）。サバイバルのプレイヤーを倒しうる。
 * マップ自体も初期設定で湧きを止める（mapRules）。変換結果の設定に頼らず、試験の環境として BDS でも止めて片付ける。
 */
async function calmBedrock(bds: BedrockServer): Promise<void> {
  const result = await bds.exec("gamerule domobspawning false");
  if (!result.ok) throw new Error(`bedrock: gamerule domobspawning: ${result.error}`);
  // No monster to kill is not an error.
  await bds.exec("kill @e[family=monster]");
}

/** 範囲・配置・観測 ID と、区画をまたぐ関数・進捗 ID の重複を検査する。 */
export function validateRepresentativeMap(map: RepresentativeMap): ScenarioDatapack {
  validate(map);
  if (new Set(map.players ?? []).size !== (map.players ?? []).length) throw new Error("試験プレイヤーの名前が重複しています");
  return collectDatapack(map.sections);
}

/** 変換器の CLI で変換する（出力が `.mcworld` なら取込用のアーカイブ）。レポートは `<出力>.report.json` と `.md`。 */
async function convertMapWorld(source: string, out: string): Promise<ConversionReportSummary> {
  const config = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } };
  const grammar = javaGrammarSources().find((source) => source.version === config.java.version);
  if (!grammar) throw new Error(`Java 文法がありません (${config.java.version})`);
  await setupJavaGrammar(grammar, { acceptMojangEula: true });
  execFileSync(process.execPath, [
    join(repoRoot, "packages/converter/src/cli.ts"), "convert", source, "--out", out,
  ], { encoding: "utf8", timeout: 600_000 });
  return summarizeConversionReport(`${out}.report.json`);
}

/**
 * 実クライアント取込用（#421）。照合と同じ初期 Java ワールドを組んで変換し、`.mcworld` と変換レポートだけを出す。
 * Java の記録と BDS の照合は走らせない。初期 Java ワールドは `<出力>.java-world` に残す。
 */
export async function exportRepresentativeMap(map: RepresentativeMap, output: string): Promise<ConversionReportSummary> {
  if (!output.toLowerCase().endsWith(".mcworld")) throw new Error("出力は .mcworld で指定してください");
  const source = `${output}.java-world`;
  for (const path of [output, source, `${output}.report.json`]) if (existsSync(path)) throw new Error(`出力が既にあります: ${path}`);
  const datapack = validateRepresentativeMap(map);
  const java = await startMapJava(map, datapack);
  try { await buildJavaWorld(java, map, datapack, source, []); }
  finally { await java.stop(); }
  // Tell the map apart in the client's world list.
  renameJavaWorld(source, "je2be representative map");
  return convertMapWorld(source, output);
}

/** 新しい出力ディレクトリに初期ワールド・Java 正解・BDS 照合結果を残す。`probeOptions` は計測用。 */
export async function runRepresentativeMap(map: RepresentativeMap, output: string, probeOptions: RuntimeProbeOptions = {}) {
  const datapack = validateRepresentativeMap(map);
  mkdirSync(output);
  const started = performance.now();
  const source = join(output, "java-world");
  const java = await recordJava(map, source, datapack);
  writeFileSync(join(output, "java.json"), JSON.stringify(java, null, 2) + "\n");

  const pendingIndex = map.sections.findIndex((section) => section.bedrockPending !== undefined);
  const playableCount = pendingIndex === -1 ? map.sections.length : pendingIndex;
  const pending = map.sections.slice(playableCount).map((section) => ({
    id: section.id,
    status: "BE 未実行" as const,
    reason: section.bedrockPending ?? `先行区画 ${map.sections[pendingIndex]!.id} が BE 未実行`,
  }));
  const compared = [];
  let report: ConversionReportSummary | undefined;
  if (playableCount > 0) {
    const { mappingsJson } = await rewriteResources();
    const geyser = geyserBlockMapper(JSON.parse(readFileSync(mappingsJson, "utf8")) as MappingTables);
    const world = join(output, "bedrock-world");
    report = await convertMapWorld(source, world);
    const playerPack = map.players?.length ? createSimulatedPlayerPack(map.players, true) : undefined;
    // Runtime storage lives in the init pack's session. Probe a copy so the converted output stays as produced.
    const probed = mkdtempSync(join(tmpdir(), "je2be-representative-"));
    let bds!: BedrockServer;
    let tickParts: TickCostSamples[] = [];
    // Like the Java fake players, start at the map spawn: the bridge's default spot can lie inside a section (#733).
    const spawnPlayers = async (bds: BedrockServer) => {
      if (!map.players?.length) return;
      await spawnSimulatedPlayers(bds, map.players, true);
      for (const name of map.players) {
        const moved = await bds.exec(`tp ${name} ${map.spawn.join(" ")}`);
        if (!moved.ok || moved.result?.successCount !== 1) throw new Error(`bedrock: tp ${name}: ${JSON.stringify(moved)}`);
      }
    };
    try {
      cpSync(world, probed, { recursive: true });
      addRuntimeProbe(join(probed, "behavior_packs", "je2be_init"), probeOptions);
      bds = await BedrockServer.start({ world: probed, worldSettings: "preserve", verifyReuse: verifyReuse(), skipLines: skipLines(), ...(playerPack ? { behaviorPacks: [playerPack], betaApis: true } : {}) });
      await bds.waitForLog((line) => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      await calmBedrock(bds);
      await spawnPlayers(bds);
      const driver: Driver = {
        setButton: async (button, pressed) => {
          const command = `setblock ${button.pos.join(" ")} ${bedrockButton(button, pressed)}`;
          const result = await bds.exec(command);
          if (!result.ok) throw new Error(`bedrock: ${command}: ${result.error}`);
        },
        wait: (ticks) => waitBedrockTicks(bds, ticks),
        restart: async () => {
          tickParts.push(await probeTickCost(bds));
          bds = await bds.restart();
          await calmBedrock(bds);
          await spawnPlayers(bds);
        },
        input: (input) => input.bedrock(bds),
        read: async (checkpoint) => ({
          ...await observeBedrock(bds, checkpoint.observe, (id, states) => minimalBlockMapper(id, states) ?? geyser(id, states)),
          ...checkpoint.observe.storage ? { storage: await probeStorage(bds, checkpoint.observe.storage) } : {},
          ...await checkpoint.extra?.bedrock(bds),
        }),
      };
      // Ticks from initialization up to the first section are not attributed to any section.
      await probeTickCost(bds);
      for (const [index, section] of map.sections.slice(0, playableCount).entries()) {
        tickParts = [];
        const readings = await play(section, driver);
        tickParts.push(await probeTickCost(bds));
        const checkpoints = [section.start, ...section.steps.flatMap((s) => "checkpoint" in s ? [s.checkpoint] : []), section.finish];
        const comparisons = readings.map(({ id, state }, i) => ({
          id, state,
          comparison: assessComparison(java[index]!.checkpoints[i]!.state, state, checkpoints[i]!.required, checkpoints[i]!.known),
        }));
        const status = comparisons.every((c) => c.comparison.passed) ? "一致" : "不一致";
        compared.push({ id: section.id, status, checkpoints: comparisons, tickCost: summarizeTickCost(tickParts), tickSamples: tickParts.flatMap((p) => p.samples), tickLines: tickParts.flatMap((p) => p.lines ? [p.lines] : []) });
      }
    } finally {
      // Keep the server log beside the outputs to locate a failed step or a stopped tick.
      if (bds) writeFileSync(join(output, "bedrock.log"), bds.log.join("\n") + "\n");
      try { await bds?.stop(); }
      finally {
        rmSync(probed, { recursive: true, force: true });
        if (playerPack) rmSync(playerPack, { recursive: true, force: true });
      }
    }
  }
  const result = { sections: [...compared, ...pending], ...report ? { report } : {}, elapsedMs: Math.round(performance.now() - started) };
  writeFileSync(join(output, "bedrock.json"), JSON.stringify(result, null, 2) + "\n");
  return result;
}
