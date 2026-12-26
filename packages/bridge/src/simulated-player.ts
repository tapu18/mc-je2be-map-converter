import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildMcstructure } from "@je2be/core";
import { BedrockServer } from "./bedrock.ts";
import { paths } from "./paths.ts";
import { createDataPack } from "./poc-kit.ts";

/**
 * GameTest の試験用プレイヤー（名前 `name`）を 8.5 -59 8.5 に置いた BDS で run を実行する。
 * プレイヤーを対象にするコマンド（playsound・tellraw・titleraw）の成功件数を観測するため（#90・#347）。
 */
export async function withSimulatedPlayer(
  name: string,
  run: (bds: BedrockServer) => Promise<void>,
  world?: string,
): Promise<void> {
  const pack = createSimulatedPlayerPack([name]);
  let bds: BedrockServer | undefined;
  try {
    bds = await BedrockServer.start({ behaviorPacks: [pack], betaApis: true, ...(world ? { world, worldSettings: "preserve" } : {}) });
    await spawnSimulatedPlayers(bds, [name]);
    await run(bds);
  } finally {
    try {
      await bds?.stop();
    } finally {
      rmSync(pack, { recursive: true, force: true });
    }
  }
}

function simulatedPlayerManifest(pack: string): { header: { uuid: string; version: number[] }; modules: { entry: string }[] } {
  const manifest = JSON.parse(readFileSync(join(paths.bridgePack, "manifest.json"), "utf8"));
  manifest.header.name = "je2be simulated player";
  manifest.header.uuid = randomUUID();
  manifest.modules[0].uuid = randomUUID();
  manifest.dependencies.push({ module_name: "@minecraft/server-gametest", version: "1.0.0-beta" });
  writeFileSync(join(pack, "manifest.json"), JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"));
  return manifest;
}

/**
 * A pack that puts one simulated player at `spawn` in `gameMode` when a converted world loads (#1300), like a player
 * who joins at the world spawn. `scriptevent je2be:smoke_sim {"name","id"}` makes it right-click the entity `id`. With
 * `op` "press", "break" (`block`), "attack" (`id`), "jump" or "stop_breaking", it answers with `je2be:smoke_sim_done {"ok","error"}` (#1520).
 * The world needs the Beta APIs experiment.
 */
export function createSpawnedPlayerPack(dir: string, name: string, spawn: { x: number; y: number; z: number }, gameMode: "Survival" | "Creative" | "Adventure" | "Spectator"): { pack_id: string; version: number[] } {
  mkdirSync(dir);
  const manifest = simulatedPlayerManifest(dir);
  writeFileSync(join(dir, manifest.modules[0]!.entry), `
import { system, world, GameMode } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
let player;
world.afterEvents.worldLoad.subscribe(() => {
  try {
    player = spawnSimulatedPlayer({...${JSON.stringify(spawn)}, dimension: world.getDimension("overworld")}, ${JSON.stringify(name)}, GameMode.${gameMode});
    console.log("JE2BE_SIMULATED_PLAYER_READY");
  } catch (error) { console.log("JE2BE_SIMULATED_PLAYER_FAILED " + String(error).replace(/\s+/g, " ")); }
});
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "je2be:smoke_sim") return;
  const request = JSON.parse(message);
  if (!request.op) {
    const target = world.getEntity(request.id);
    if (player?.isValid && target) player.interactWithEntity(target);
    return;
  }
  let ok = false, error;
  try {
    if (request.op === "press") { player.lookAtBlock(request.block); ok = player.interactWithBlock(request.block); }
    else if (request.op === "attack") ok = player.attackEntity(world.getEntity(request.id));
    else if (request.op === "break") { player.lookAtBlock(request.block); ok = player.breakBlock(request.block); }
    else if (request.op === "stop_breaking") { player.stopBreakingBlock(); ok = true; }
    else if (request.op === "jump") ok = player.jump();
    else error = "unknown op " + request.op;
  } catch (e) { error = String(e); }
  system.sendScriptEvent("je2be:smoke_sim_done", JSON.stringify({ok, error}));
});
`);
  return { pack_id: manifest.header.uuid, version: manifest.header.version };
}

export function createSimulatedPlayerPack(names: string[], withoutStructure = false): string {
  const pack = createDataPack({ empty: buildMcstructure({ size: [1, 2, 1], blocks: [] }) });
  const manifest = simulatedPlayerManifest(pack);
  // GameTest の構造物を置くと、変換済みの近くの回路を消す場合がある。
  const script = withoutStructure ? `
import { system, world, GameMode, ItemStack } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
const players = new Map();
world.afterEvents.worldLoad.subscribe(() => {
  for (const name of ${JSON.stringify(names)}) players.set(name, spawnSimulatedPlayer({x: 8.5, y: -59, z: 8.5, dimension: world.getDimension("overworld")}, name, GameMode.Survival));
  console.log("JE2BE_SIMULATED_PLAYER_READY");
});
${inputHandler}
` : `
import { register } from "@minecraft/server-gametest";
register("je2be", "simulated_player", (test) => {
  for (const name of ${JSON.stringify(names)}) test.spawnSimulatedPlayer({ x: 0, y: 0, z: 0 }, name);
  console.log("JE2BE_SIMULATED_PLAYER_READY");
}).structureName("je2be:empty").maxTicks(5000);
`;
  writeFileSync(join(pack, manifest.modules[0]!.entry), script);
  return pack;
}

// Player input that the client sends; the converted runtime observes it via normal world events.
// Only the structure-free pack (representative map) accepts these requests.
const inputHandler = `
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "je2be:sim") return;
  let request;
  try {
    request = JSON.parse(message);
    const player = players.get(request.name);
    if (!player?.isValid) throw Error("unknown simulated player " + request.name);
    const target = () => {
      const found = player.dimension.getEntities({tags: [request.tag]});
      if (found.length !== 1) throw Error("expected one entity tagged " + request.tag + ", found " + found.length);
      return found[0];
    };
    let result;
    if (request.op === "use") result = player.useItemInSlot(player.selectedSlotIndex);
    else if (request.op === "stop") result = player.stopUsingItem()?.typeId ?? null;
    else if (request.op === "select") player.selectedSlotIndex = request.slot;
    else if (request.op === "interact") result = player.interactWithEntity(target());
    else if (request.op === "attack") result = player.attackEntity(target());
    // GameTest's interactWithBlock does not raise playerInteractWithBlock for a sign; using an item does (#589).
    else if (request.op === "useOnBlock") result = player.useItemOnBlock(new ItemStack(request.item), request.block, request.face, request.faceLocation);
    else if (request.op === "useHeldOnBlock") result = player.useItemInSlotOnBlock(player.selectedSlotIndex, request.block, request.face, request.faceLocation);
    else if (request.op === "chat") result = player.chat(request.message) ?? null;
    else if (request.op === "command") result = player.runCommand(request.command).successCount;
    else if (request.op === "disconnect") player.disconnect();
    else if (request.op === "permission") result = (player.commandPermissionLevel = request.level);
    else throw Error("unknown op " + request.op);
    console.log("JE2BE_SIM_RES " + JSON.stringify({key: request.key, ok: true, result}));
  } catch (error) {
    console.log("JE2BE_SIM_RES " + JSON.stringify({key: request?.key, ok: false, error: String(error)}));
  }
});
`;

export type SimulatedInput =
  /** `disconnect` leaves the game. */
  | { op: "use" | "stop" | "disconnect"; name: string }
  | { op: "select"; name: string; slot: number }
  | { op: "interact" | "attack"; name: string; tag: string }
  /**
   * Right-click a block with an item (`SimulatedPlayer.useItemOnBlock`). `faceLocation` is relative to the block's north-west bottom corner.
   */
  | { op: "useOnBlock"; name: string; item: string; block: { x: number; y: number; z: number }; face: "Down" | "Up" | "North" | "South" | "West" | "East"; faceLocation: { x: number; y: number; z: number } }
  /** The same with the held item, which leaves the hand when the block takes it (#1222). */
  | { op: "useHeldOnBlock"; name: string; block: { x: number; y: number; z: number }; face: "Down" | "Up" | "North" | "South" | "West" | "East"; faceLocation: { x: number; y: number; z: number } }
  /** Chat text the client sends, including a typed `/command` (#724). */
  | { op: "chat"; name: string; message: string }
  /** `Entity.runCommand` with the player as the source (compared with chat in #724). */
  | { op: "command"; name: string; command: string }
  /** CommandPermissionLevel (0 = Any, 1 = GameDirectors) of the player. */
  | { op: "permission"; name: string; level: number };

let inputKey = 0;
/** GameTest の SimulatedPlayer にクライアント入力をさせる（createSimulatedPlayerPack(names, true) のパックが必要）。結果の値を返す。 */
export async function simulatedInput(bds: BedrockServer, input: SimulatedInput): Promise<unknown> {
  const key = `${process.pid}-${++inputKey}`;
  bds.console(`scriptevent je2be:sim ${JSON.stringify({ ...input, key })}`);
  const line = await bds.waitForLog((l) => l.includes("JE2BE_SIM_RES") && l.includes(`"key":"${key}"`), 10_000, `simulated input ${input.op}`);
  const response = JSON.parse(line.slice(line.indexOf("JE2BE_SIM_RES ") + 14)) as { ok: boolean; result?: unknown; error?: string };
  if (!response.ok) throw new Error(`simulated input ${input.op}: ${response.error}`);
  return response.result;
}

export async function spawnSimulatedPlayers(bds: BedrockServer, names: string[], withoutStructure = false): Promise<void> {
  if (!withoutStructure) {
    const started = await bds.exec("gametest run je2be:simulated_player");
    if (!started.ok || started.result?.successCount !== 1) throw new Error(`gametest did not start: ${JSON.stringify(started)}`);
  }
  await bds.waitForLog((line) => line.includes("JE2BE_SIMULATED_PLAYER_READY"), 10_000, "simulated player");
  for (const name of names) {
    const moved = await bds.exec(`tp ${name} 8.5 -59 8.5`);
    if (!moved.ok || moved.result?.successCount !== 1) throw new Error(`simulated player did not move: ${JSON.stringify(moved)}`);
  }
}
