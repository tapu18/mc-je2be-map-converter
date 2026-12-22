// シナリオを Java 版サーバーと BDS で実行し、観測結果をそろえた形で返す（#38）。
// どちらもシナリオごとに新しいワールドで起動する（状態が混ざらないように）。
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createSimulatedPlayerPack, simulatedInput, spawnSimulatedPlayers } from "../simulated-player.ts";
import { observeJavaPlayers, observeJavaWorldSpawn } from "./players.ts";
import { bedrockTriggerInput, buildMcstructure, commandBlock, type Facing as BeFacing } from "@je2be/core";
import { compileBedrockRewrite, convertWorld, INIT_LOG_MARK, writeBlockCommands, javaGrammarSources, setupJavaGrammar, type BedrockRewrite, type ConvertReport } from "@je2be/converter";
import { BedrockServer } from "../bedrock.ts";
import { dumpJavaWorld } from "../java-dump.ts";
import { JavaServer, waitForJavaChunk } from "../java.ts";
import { paths, repoRoot } from "../paths.ts";
import { rewriteResources } from "../rewrite-resources.ts";
import { createDataPack, waitBedrockTicks } from "../poc-kit.ts";
import { observeBedrockEffects, observeJavaEffects } from "./effects.ts";
import { scenariosDir } from "./load.ts";
import { loadScenarioDatapack, scenarioFunctionPath, startScenarioJava, type ScenarioJavaVersion } from "./datapack.ts";
import { normalizeBedrock, normalizeJava, type BedrockBlockMapper, type RawBlock, type RawEntity, type RawScores } from "./normalize.ts";
import type { Action, NormalizedState, Observe, Scenario, ScenarioCommandBlock, Vec3 } from "./types.ts";

const FACING_TO_BE: Record<ScenarioCommandBlock["facing"], BeFacing> = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 };

/** Java のコマンドの応答のうち、失敗を表すもの */
const JAVA_ERROR = /Unknown or incomplete command|Incorrect argument|<--\[HERE\]|Unknown (function|objective|scoreboard objective)|Expected /;

export class ScenarioError extends Error {}

export function blockRange(b: { from: Vec3; to?: Vec3 }): [Vec3, Vec3] {
  return [b.from, b.to ?? b.from];
}

// ---- Java ----

export async function javaTicks(java: JavaServer, n: number): Promise<void> {
  const gametime = async (): Promise<number> => Number(/(\d+)/.exec(await java.exec("time query gametime"))?.[1]);
  const start = await gametime();
  await java.exec(`tick step ${n}`);
  const deadline = Date.now() + 30_000 + n * 100;
  while ((await gametime()) < start + n) {
    if (Date.now() > deadline) throw new ScenarioError(`java: tick step ${n} did not finish`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Java 側の input の成否を一時的に置く storage。play の後に観測するだけで、変換には入らない */
const INPUT_STORAGE = "je2be_scenario:input";

export async function javaAction(java: JavaServer, a: Action, log: string[], inputs?: boolean[]): Promise<void> {
  if ("input" in a) {
    if (!inputs) throw new ScenarioError("input is only supported in play");
    // RCON has no player source. Run as and at the player; store success sees the command's own failures too.
    await java.exec(`data remove storage ${INPUT_STORAGE} ok`);
    const command = `execute store success storage ${INPUT_STORAGE} ok byte 1 as ${a.input.player} at @s run ${a.input.command}`;
    const res = await java.exec(command);
    const read = await java.exec(`data get storage ${INPUT_STORAGE} ok`);
    log.push(`> ${command}\n${res}\n${read}`);
    const ok = /: ([01])b$/.exec(read.trim());
    // A command Java cannot parse never runs, so nothing is stored. The player's input fails the same way.
    if (!ok && !JAVA_ERROR.test(res)) throw new ScenarioError(`java: input ${a.input.command}: ${res} / ${read}`);
    inputs.push(ok?.[1] === "1");
  } else if ("interact" in a) {
    if (!inputs) throw new ScenarioError("interact is only supported in play");
    const { player, tag } = a.interact;
    const pos = await java.exec(`data get entity @e[tag=${tag},limit=1] Pos`);
    const at = /\[(-?[\d.E-]+)d, (-?[\d.E-]+)d, (-?[\d.E-]+)d\]/.exec(pos);
    if (!at) throw new ScenarioError(`java: interact ${tag}: ${pos}`);
    const res = await java.rightClickFakePlayer(player, [Number(at[1]), Number(at[2]) + 0.5, Number(at[3])]);
    log.push(`> ${player} use once on ${tag} at ${at.slice(1).join(" ")}\n${res}`);
  } else if ("run" in a) {
    const res = await java.exec(a.run);
    log.push(`> ${a.run}\n${res}`);
    if (JAVA_ERROR.test(res)) throw new ScenarioError(`java: ${a.run}: ${res}`);
  } else if ("ticks" in a) {
    await javaTicks(java, a.ticks);
  } else if ("restart" in a) {
    throw new ScenarioError("restart is only supported in runJava");
  } else {
    for (const cb of a.commandBlocks) {
      const id = cb.kind === "impulse" ? "command_block" : cb.kind === "chain" ? "chain_command_block" : "repeating_command_block";
      const nbt = `{Command:${JSON.stringify(cb.command)},auto:${cb.alwaysActive === false ? 0 : 1}b}`;
      const res = await java.exec(`setblock ${cb.pos.join(" ")} minecraft:${id}[facing=${cb.facing},conditional=${cb.conditional ? "true" : "false"}]${nbt}`);
      log.push(`> setblock ${cb.pos.join(" ")} ${id}\n${res}`);
      if (!/Changed the block/.test(res)) throw new ScenarioError(`java: command block at ${cb.pos}: ${res}`);
    }
  }
}

async function runJavaSetup(java: JavaServer, s: Scenario, log: string[]): Promise<void> {
  for (const c of s.setup) await javaAction(java, { run: c }, log);
  for (const { dimension, pos } of s.javaWaitForChunks ?? []) {
    await waitForJavaChunk(java, dimension, pos);
    log.push(`Java chunk loaded: ${dimension} ${pos.join(" ")}`);
  }
}

export async function runJava(s: Scenario, version?: ScenarioJavaVersion, start = JavaServer.start): Promise<{ state: NormalizedState; log: string[] }> {
  if (s.players?.length && version) throw new ScenarioError("試験プレイヤーは固定版 Carpet 専用。旧版の記録には使えない");
  const log: string[] = [];
  let java = await startScenarioJava(s.datapack, version, s.players?.length ? JavaServer.startCarpet : start);
  try {
    // tick を止め、シナリオの ticks だけ進める（決定的にするため）
    await java.exec("tick freeze");
    for (const name of s.players ?? []) await java.spawnFakePlayer(name, [8.5, -59, 8.5]);
    await runJavaSetup(java, s, log);
    if (s.datapack) await loadScenarioDatapack(java, s.datapack, log, version);
    for (const a of s.actions) {
      if ("restart" in a) {
        await java.dump({});
        java = await java.restart();
        await java.exec("tick freeze");
        log.push("> save and restart");
      } else await javaAction(java, a, log);
    }
    const inputs: boolean[] = [];
    for (const a of s.play ?? []) await javaAction(java, a, log, inputs);
    const state = await observeJava(java, s.observe, log);
    if (s.observe.inputs) state.inputs = inputs;
    return { state, log };
  } finally {
    await java.stop();
  }
}

export async function observeJava(java: JavaServer, observe: Observe, log: string[]): Promise<NormalizedState> {
  const entityEffects = observe.entityEffects && await observeJavaEffects(java, observe.entityEffects, log);
  const dump = await java.dump({
    scores: !!(observe.scores || observe.entityScores),
    storage: !!observe.storage,
    entities: !!(observe.entityTags || observe.entityPoses),
  });
  const blocks = [];
  for (const b of observe.blocks ?? []) {
    const [from, to] = blockRange(b);
    blocks.push(...(dumpJavaWorld(java.worldDirectory, { blocks: { from, to } }).blocks ?? []));
  }
  const entities = dump.entities?.map((e) => {
    const name = (e.nbt as { CustomName?: string | { text?: string } }).CustomName;
    const scores = Object.fromEntries((observe.entityScores ?? []).flatMap((id) => {
      const score = dump.scores?.find((o) => o.objective === id)?.scores.find((row) => row.participant === e.id)?.score;
      return score === undefined ? [] : [[id, score]];
    }));
    return { ...e, nameTag: typeof name === "string" ? name : name?.text ?? "", scores };
  });
  const state = normalizeJava(observe, {
    ...(dump.scores ? { scores: dump.scores } : {}),
    ...(dump.storage ? { storage: dump.storage } : {}),
    ...(entities ? { entities } : {}),
    blocks,
  });
  if (entityEffects) state.entityEffects = entityEffects;
  if (observe.players) state.players = await observeJavaPlayers(java, observe.players);
  if (observe.worldSpawn) state.worldSpawn = await observeJavaWorldSpawn(java);
  return state;
}

// ---- 変換 ----

const fixedJavaVersion = (): string =>
  (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } }).java.version;

const chunkerJar = (): string => {
  const servers = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } };
  return join(paths.servers, "tools", `chunker-cli-${servers.chunker.version}.jar`);
};

/** 保存したワールドを、Tier3 の BE 側の実装を取り込んだときと同じ形に書き直す（#1152） */
function applyBedrockRewrite(s: Scenario, world: string): BedrockRewrite[] {
  if (!s.bedrockRewrite) return [];
  const { script, functions, javaFunctions = {}, commands = [] } = s.bedrockRewrite;
  const code = compileBedrockRewrite(readFileSync(join(scenariosDir, script), "utf8"), functions);
  const existing = Object.fromEntries(functions.filter(id => s.datapack?.functions[id]).map(id => [id, [] as string[]]));
  for (const [id, lines] of Object.entries({ ...javaFunctions, ...existing })) {
    const file = scenarioFunctionPath(world, id);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, lines.map(line => line + "\n").join(""));
  }
  if (commands.length) writeBlockCommands(world, "minecraft:overworld", commands.map(({ pos, command }) => [pos, command]));
  return [{ id: s.id ?? "scenario", functions, code }];
}

/**
 * Java で setup と actions まで行ったワールドを保存し、変換器に通す。変換後の BE ワールドのディレクトリを返す。
 * 呼び出し側で work を消すこと
 */
export async function buildConvertedWorld(s: Scenario, log: string[]): Promise<{ work: string; world: string; report: ConvertReport }> {
  if (s.datapack) {
    const grammar = javaGrammarSources().find((source) => source.version === fixedJavaVersion());
    if (!grammar) throw new ScenarioError("fixed Java grammar source missing");
    await setupJavaGrammar(grammar);
  }
  const java = await startScenarioJava(s.datapack);
  const work = mkdtempSync(join(tmpdir(), "je2be-scenario-convert-"));
  try {
    try {
      await java.exec("tick freeze");
      await runJavaSetup(java, s, log);
      if (s.datapack) await loadScenarioDatapack(java, s.datapack, log);
      for (const a of s.actions) await javaAction(java, a, log);
      await java.dump({});
    } finally {
      await java.stop();
    }
    cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
    const bedrockRewrites = applyBedrockRewrite(s, join(work, "java"));
    const world = join(work, "bedrock");
    const report = convertWorld(join(work, "java"), world, { java: paths.java, chunkerJar: chunkerJar(), rewrite: await rewriteResources(), bedrockRewrites });
    log.push(`convert: ${JSON.stringify(report)}`);
    return { work, world, report };
  } catch (e) {
    rmSync(work, { recursive: true, force: true });
    throw e;
  }
}

// ---- Bedrock ----

/** コマンドブロックを置く操作ごとに .mcstructure を作り、データだけのビヘイビアーパックにまとめる */
function buildStructurePack(actions: Action[]): { dir: string; loads: Map<Action, { id: string; origin: Vec3 }> } {
  const structures: Record<string, Uint8Array> = {};
  const loads = new Map<Action, { id: string; origin: Vec3 }>();
  actions.forEach((a, i) => {
    if (!("commandBlocks" in a)) return;
    const min = [0, 1, 2].map((k) => Math.min(...a.commandBlocks.map((c) => c.pos[k]!))) as Vec3;
    const max = [0, 1, 2].map((k) => Math.max(...a.commandBlocks.map((c) => c.pos[k]!))) as Vec3;
    const blocks = a.commandBlocks.map((c) =>
      commandBlock({
        pos: [c.pos[0] - min[0], c.pos[1] - min[1], c.pos[2] - min[2]],
        kind: c.kind,
        command: c.command,
        facing: FACING_TO_BE[c.facing],
        conditional: c.conditional ?? false,
        alwaysActive: c.alwaysActive ?? true,
      }),
    );
    const size = [0, 1, 2].map((k) => max[k]! - min[k]! + 1) as Vec3;
    // fillAir: false で、周りの既存ブロックを消さない
    structures[`cb_${i}`] = buildMcstructure({ size, blocks, fillAir: false });
    loads.set(a, { id: `je2be:cb_${i}`, origin: min });
  });
  return { dir: createDataPack(structures), loads };
}

export async function runBedrock(s: Scenario, mapBlock?: BedrockBlockMapper): Promise<{ state: NormalizedState; log: string[] }> {
  const log: string[] = [];
  if (s.bedrockPending) throw new ScenarioError(`${s.id}: BE は未実行 — ${s.bedrockPending}`);
  if (s.play && s.bedrock) throw new ScenarioError(`${s.id}: play（変換を通す）と bedrock は併用できない`);
  const converted = s.play ? await buildConvertedWorld(s, log) : undefined;
  if (converted && s.chainRoute) {
    const chains = converted.report.commands?.chains ?? [];
    const other = chains.filter((chain) => chain.status !== s.chainRoute);
    if (!chains.length || other.length) {
      rmSync(converted.work, { recursive: true, force: true });
      throw new ScenarioError(`${s.id}: チェーンが ${s.chainRoute} に振り分けられていない: ${JSON.stringify(chains.length ? other : "チェーンがない")}`);
    }
  }
  // 変換を通すときは、setup と actions は変換前の Java ワールドで済んでいる
  const setup = converted ? [] : (s.bedrock?.setup ?? s.setup);
  const actions = converted ? (s.play ?? []) : (s.bedrock?.actions ?? s.actions);
  const pack = buildStructurePack(actions);
  const playerPack = s.players?.length ? createSimulatedPlayerPack(s.players, true) : undefined;
  let bds: BedrockServer;
  try {
    bds = await BedrockServer.start({ behaviorPacks: [pack.dir, ...(playerPack ? [playerPack] : [])], ...(playerPack ? { betaApis: true } : {}), ...(converted ? { world: converted.world, worldSettings: "preserve" as const } : {}) });
  } catch (e) {
    rmSync(pack.dir, { recursive: true, force: true });
    if (playerPack) rmSync(playerPack, { recursive: true, force: true });
    if (converted) rmSync(converted.work, { recursive: true, force: true });
    throw e;
  }
  try {
    if (converted) {
      // 初期化パックがスコアを書き込み終えるのを待つ（初回読み込み時に1度だけ動く）
      const line = await bds.waitForLog((l) => l.includes(INIT_LOG_MARK), 30_000, "init pack");
      log.push(line);
    }
    if (s.players?.length) {
      await spawnSimulatedPlayers(bds, s.players, true);
      // GameTest は生成時に専用のリスポーン地点を設定する。Java の初期状態に合わせる。
      const reset = await bds.request("playerResetSpawn", {names: s.players});
      if (!reset.ok) throw new ScenarioError(`bedrock player reset failed: ${reset.error}`);
    }
    const run = async (c: string): Promise<void> => {
      const res = await bds.exec(c);
      log.push(`> ${c}\n${JSON.stringify(res.ok ? res.result : res.error)}`);
      if (!res.ok) throw new ScenarioError(`bedrock: ${c}: ${res.error}`);
    };
    for (const c of setup) await run(c);
    const inputs: boolean[] = [];
    for (const a of actions) {
      if ("input" in a) {
        // The player is the command's source, as when typed in chat. GameTest chat does not run commands (#724).
        const command = bedrockTriggerInput(a.input.command);
        if (!converted || !command) throw new ScenarioError(`bedrock: no player input entry for ${a.input.command}`);
        const count = await simulatedInput(bds, { op: "command", name: a.input.player, command });
        log.push(`> ${a.input.player}: /${command}\n${JSON.stringify(count)}`);
        inputs.push(typeof count === "number" && count > 0);
      } else if ("interact" in a) {
        const accepted = await simulatedInput(bds, { op: "interact", name: a.interact.player, tag: a.interact.tag });
        log.push(`> ${a.interact.player} interact with ${a.interact.tag}\n${JSON.stringify(accepted)}`);
      } else if ("run" in a) await run(a.run);
      else if ("ticks" in a) await waitBedrockTicks(bds, a.ticks);
      else if ("restart" in a) throw new ScenarioError("bedrock: restart is not supported");
      else if ("commandBlocks" in a) {
        const load = pack.loads.get(a)!;
        const res = await bds.exec(`structure load ${load.id} ${load.origin.join(" ")}`);
        log.push(`> structure load ${load.id}\n${JSON.stringify(res)}`);
        if (res.result?.successCount !== 1) throw new ScenarioError(`bedrock: structure load ${load.id}: ${JSON.stringify(res)}`);
      }
    }
    const state = await observeBedrock(bds, s.observe, mapBlock);
    if (s.observe.inputs) state.inputs = inputs;
    return { state, log };
  } finally {
    await bds.stop();
    rmSync(pack.dir, { recursive: true, force: true });
    if (playerPack) rmSync(playerPack, { recursive: true, force: true });
    if (converted) rmSync(converted.work, { recursive: true, force: true });
  }
}

export async function observeBedrock(bds: BedrockServer, spec: Observe, mapBlock?: BedrockBlockMapper): Promise<NormalizedState> {
  const observe = async <T>(op: string, args: Record<string, unknown> = {}): Promise<T> => {
    const response = await bds.request<T>(op, args);
    if (!response.ok || response.result === undefined) throw new ScenarioError(`bedrock observation failed: ${op}: ${response.error ?? "no result"}`);
    return response.result;
  };
  const entityEffects = spec.entityEffects
    ? await observeBedrockEffects(bds, spec.entityEffects)
    : undefined;
  const scores = spec.scores ? await observe<RawScores[]>("scores") : undefined;
  const blocks: RawBlock[] = [];
  for (const b of spec.blocks ?? []) {
    const [from, to] = blockRange(b);
    blocks.push(...await observe<RawBlock[]>("blocks", { from, to }));
  }
  const entities = spec.entityTags || spec.entityPoses ? await observe<RawEntity[]>("entities", { scoreObjectives: spec.entityScores ?? [] }) : undefined;
  const state = normalizeBedrock(spec, { ...(scores ? { scores } : {}), blocks, ...(entities ? { entities } : {}) }, mapBlock);
  if (entityEffects) state.entityEffects = entityEffects;
  if (spec.players) state.players = await observe<NonNullable<NormalizedState["players"]>>("playerState", { names: spec.players });
  if (spec.worldSpawn) state.worldSpawn = await observe<Vec3>("worldSpawn");
  return state;
}
