// シナリオを Java 版サーバーと BDS で実行し、観測結果をそろえた形で返す（#38）。
// どちらもシナリオごとに新しいワールドで起動する（状態が混ざらないように）。
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createSimulatedPlayerPack, simulatedInput, spawnSimulatedPlayers } from "../simulated-player.ts";
import { bedrockTriggerInput, buildMcstructure, commandBlock, type Facing as BeFacing } from "@je2be/core";
import { compileBedrockRewrite, convertWorld, INIT_LOG_MARK, writeBlockCommands, javaGrammarSources, setupJavaGrammar, withTestOnlyJava, type BedrockRewrite, type ConvertReport } from "@je2be/converter";
import { BedrockServer, verifyReuse } from "../bedrock.ts";
import { paths, repoRoot } from "../paths.ts";
import { rewriteResources } from "../rewrite-resources.ts";
import { createDataPack, waitBedrockTicks } from "../poc-kit.ts";
import { observeBedrockEffects } from "./effects.ts";
import { scenariosDir } from "./load.ts";
import { loadScenarioDatapack, scenarioFunctionPath, startScenarioJava, type ScenarioJavaVersion } from "./datapack.ts";
import { scenarioJavaVersion } from "./java-version.ts";
import { normalizeBedrock, type BedrockBlockMapper, type RawBlock, type RawEntity, type RawScores } from "./normalize.ts";
import { blockRange, facePoint, javaAction, runJavaSetup, ScenarioError } from "./run-java.ts";
import type { Action, Face, NormalizedState, Observe, Scenario, ScenarioCommandBlock, Vec3 } from "./types.ts";

// Java 側は run-java.ts。既存の呼び出し元のためにここからも出す
export { blockRange, javaAction, javaTicks, observeJava, runJava, ScenarioError } from "./run-java.ts";

const FACING_TO_BE: Record<ScenarioCommandBlock["facing"], BeFacing> = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 };

// ---- 変換 ----

const fixedJavaVersion = (): string =>
  (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } }).java.version;

const chunkerJar = (): string => {
  const servers = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } };
  return join(paths.servers, "tools", `chunker-cli-${servers.chunker.version}.jar`);
};

/** 保存したワールドを、Tier3 の BE 側の実装を取り込んだときと同じ形に書き直す（#1152） */
function applyBedrockRewrite(s: Scenario, world: string, version?: ScenarioJavaVersion): BedrockRewrite[] {
  if (!s.bedrockRewrite) return [];
  const { script, functions, javaFunctions = {}, commands = [] } = s.bedrockRewrite;
  const code = compileBedrockRewrite(readFileSync(join(scenariosDir, script), "utf8"), functions);
  const existing = Object.fromEntries(functions.filter(id => s.datapack?.functions[id]).map(id => [id, [] as string[]]));
  for (const [id, lines] of Object.entries({ ...javaFunctions, ...existing })) {
    const file = scenarioFunctionPath(world, id, version?.functionDirectory);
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
  const version = await scenarioJavaVersion(s.java);
  if (s.datapack && !version) {
    const grammar = javaGrammarSources().find((source) => source.version === fixedJavaVersion());
    if (!grammar) throw new ScenarioError("fixed Java grammar source missing");
    await setupJavaGrammar(grammar);
  }
  const java = await startScenarioJava(s.datapack, version);
  const work = mkdtempSync(join(tmpdir(), "je2be-scenario-convert-"));
  try {
    try {
      await java.exec("tick freeze");
      await runJavaSetup(java, s, log);
      if (s.datapack) await loadScenarioDatapack(java, s.datapack, log, version);
      for (const a of s.actions) await javaAction(java, a, log);
      await java.dump({});
    } finally {
      await java.stop();
    }
    cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
    const bedrockRewrites = applyBedrockRewrite(s, join(work, "java"), version);
    const world = join(work, "bedrock");
    const rewrite = await rewriteResources();
    // A scenario can name a version before its conversion is published (#1670).
    const report = withTestOnlyJava(() => convertWorld(join(work, "java"), world, { java: paths.java, chunkerJar: chunkerJar(), rewrite, bedrockRewrites }));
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
    bds = await BedrockServer.start({ behaviorPacks: [pack.dir, ...(playerPack ? [playerPack] : [])], ...(playerPack ? { betaApis: true } : {}), ...(converted ? { world: converted.world, worldSettings: "preserve" as const, verifyReuse: verifyReuse() } : {}) });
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
      } else if ("useOn" in a) {
        const { player, block: [x, y, z], face } = a.useOn;
        const used = await simulatedInput(bds, { op: "useHeldOnBlock", name: player, block: { x, y, z }, face: `${face[0]!.toUpperCase()}${face.slice(1)}` as Capitalize<Face>, faceLocation: facePoint(face) });
        log.push(`> ${player} use on ${x} ${y} ${z} ${face}\n${JSON.stringify(used)}`);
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
