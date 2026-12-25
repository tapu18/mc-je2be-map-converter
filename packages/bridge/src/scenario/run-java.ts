// シナリオを Java 版サーバーで実行し、観測結果をそろえた形で返す（#38）。
// シナリオの Java の照合（java-golden.ts）が使う。製品のコード（core・converter）の利用は
// tools/server-test-plan.ts の JAVA_SCENARIO_SOURCES に載せ、変わったら Java の照合を流す（#1331）。
// 変換や BE の処理はここに置かない（import をたどる検査が Java の照合の範囲に数える）。
import { dumpJavaWorld } from "../java-dump.ts";
import { JavaServer, waitForJavaChunk } from "../java.ts";
import { loadScenarioDatapack, startScenarioJava, type ScenarioJavaVersion } from "./datapack.ts";
import { observeJavaEffects } from "./effects.ts";
import { normalizeJava } from "./normalize.ts";
import { observeJavaPlayers, observeJavaWorldSpawn } from "./players.ts";
import type { Action, Face, NormalizedState, Observe, Scenario, Vec3 } from "./types.ts";

/** Java のコマンドの応答のうち、失敗を表すもの */
const JAVA_ERROR = /Unknown or incomplete command|Incorrect argument|<--\[HERE\]|Unknown (function|objective|scoreboard objective)|Expected /;

export class ScenarioError extends Error {}

export function blockRange(b: { from: Vec3; to?: Vec3 }): [Vec3, Vec3] {
  return [b.from, b.to ?? b.from];
}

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

/** The middle of a thin thing whose front looks to `face`, from the corner of its block. */
export function facePoint(face: Face): { x: number; y: number; z: number } {
  const at = { down: ["y", 0.97], up: ["y", 0.03], north: ["z", 0.97], south: ["z", 0.03], west: ["x", 0.97], east: ["x", 0.03] } as const;
  return { x: 0.5, y: 0.5, z: 0.5, [at[face][0]]: at[face][1] };
}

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
  } else if ("useOn" in a) {
    if (!inputs) throw new ScenarioError("useOn is only supported in play");
    const { player, block, face } = a.useOn, inFace = facePoint(face);
    const res = await java.rightClickFakePlayer(player, [block[0] + inFace.x, block[1] + inFace.y, block[2] + inFace.z]);
    log.push(`> ${player} use once on ${block.join(" ")} ${face}\n${res}`);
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

export async function runJavaSetup(java: JavaServer, s: Scenario, log: string[]): Promise<void> {
  for (const c of s.setup) await javaAction(java, { run: c }, log);
  for (const { dimension, pos } of s.javaWaitForChunks ?? []) {
    await waitForJavaChunk(java, dimension, pos);
    log.push(`Java chunk loaded: ${dimension} ${pos.join(" ")}`);
  }
}

export async function runJava(s: Scenario, version?: ScenarioJavaVersion, start = JavaServer.start): Promise<{ state: NormalizedState; log: string[] }> {
  if (s.players?.length && version) throw new ScenarioError("試験プレイヤーは固定版 Carpet 専用。旧版の記録には使えない");
  if (s.java && !version) throw new ScenarioError(`${s.id}: 作品の版（java）のシナリオは、その版のサーバーを渡して実行する`);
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
