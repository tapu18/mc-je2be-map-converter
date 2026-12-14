// 接続クライアントで、素手と持ち物でチェスト・飾り壺を右クリックし、before イベントとキャンセルの効き方を測る（#1006）。
// GameTest の擬似プレイヤーは素手の操作でイベントを起こさないため、CI では流さず、docs/findings に書いた手順で手元で流す。
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { BedrockServer } from "../../packages/bridge/src/bedrock.ts";
import { paths } from "../../packages/bridge/src/paths.ts";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import { freeUdpPort } from "../../packages/bridge/src/resources.ts";

const require = createRequire(import.meta.url);
const { createVanillaClient } = require("bedrock-protocol/tools/vanillaClient.js");
const here = dirname(fileURLToPath(import.meta.url));
const username = "BlockProbe", version = "1.26.70";

const script = `
import { world } from "@minecraft/server";
const log = value => console.log("CLIENT_EVENT " + JSON.stringify(value));
world.beforeEvents.playerInteractWithBlock.subscribe(event => {
  const item = event.itemStack?.typeId ?? null, x = event.block.x;
  const cancel = x === 10 && item !== "minecraft:barrier" && !(event.player.isSneaking && item);
  if (cancel) event.cancel = true;
  log({event: "before", x, item, first: event.isFirstEvent, sneaking: event.player.isSneaking, cancel});
});
world.afterEvents.playerInteractWithBlock.subscribe(event => log({event: "after", x: event.block.x, item: event.itemStack?.typeId ?? null}));
world.afterEvents.blockContainerOpened.subscribe(event => log({event: "opened", x: event.block.x}));
`;
/** Blocks at x 10 are locked for everything but a barrier, unless the player sneaks with an item. */
const trials: Record<string, {x: number; block: string; item?: string; sneak?: boolean}> = {
  unlockedEmpty: {x: 8, block: "chest"}, unlockedStick: {x: 8, block: "chest", item: "stick"},
  lockedEmpty: {x: 10, block: "chest"}, lockedStick: {x: 10, block: "chest", item: "stick"}, lockedKey: {x: 10, block: "chest", item: "barrier"},
  lockedSneakEmpty: {x: 10, block: "chest", sneak: true}, lockedSneakStone: {x: 10, block: "chest", item: "stone", sneak: true},
  potEmpty: {x: 8, block: "decorated_pot"}, potStick: {x: 8, block: "decorated_pot", item: "stick"},
};

const scratch = mkdtempSync(join(tmpdir(), "je2be-block-client-"));
let bds: BedrockServer | undefined, client: any, timer: NodeJS.Timeout | undefined;
try {
  const bedrock = join(scratch, "bedrock"), pack = join(scratch, "pack");
  cpSync(paths.bedrockServer, bedrock, {recursive: true, filter: source => !["worlds", ".je2be.lock"].includes(basename(source))});
  symlinkSync(join(paths.servers, "tools"), join(scratch, "tools"));
  Object.assign(paths, {bedrockServer: bedrock, servers: scratch});
  mkdirSync(join(pack, "scripts"), {recursive: true});
  const manifest = JSON.parse(readFileSync(join(here, "pack/manifest.json"), "utf8"));
  manifest.dependencies = manifest.dependencies.filter((entry: {module_name: string}) => entry.module_name === "@minecraft/server");
  writeFileSync(join(pack, "manifest.json"), JSON.stringify(manifest));
  writeFileSync(join(pack, "scripts/main.js"), script);

  const properties = join(bedrock, "server.properties");
  const udpPort = await freeUdpPort("udp4");
  writeFileSync(properties, readFileSync(properties, "utf8").replace(/^transport=.*$/m, "transport=nethernet")
    .replace(/^server-ip=.*$/m, "server-ip=127.0.0.1").replace(/^server-udp-ports=.*$/m, `server-udp-ports=${udpPort}`));
  bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: false});
  const port = Number(/^server-port=(\d+)$/m.exec(readFileSync(properties, "utf8"))![1]);
  client = createVanillaClient({host: "127.0.0.1", port, username, offline: true, transport: "nethernet", version, connectTimeout: 20_000});
  client.on("error", (error: unknown) => console.error(error));
  const acceptPacks = () => client.write("resource_pack_client_response", {response_status: "completed", response_status_name: "resourcepackstackfinished", resourcepackids: []});
  client.once("resource_packs_info", () => {
    client.once("resource_pack_stack", acceptPacks);
    acceptPacks();
    client.queue("client_cache_status", {enabled: false});
    client.queue("request_chunk_radius", {chunk_radius: 4});
  });
  const hotbar = new Map<number, unknown>();
  client.on("inventory_content", (packet: any) => { if (packet.window_id === "inventory") for (const [slot, item] of packet.input.entries()) hotbar.set(slot, item); });
  client.on("inventory_slot", (packet: any) => { if (packet.window_id === "inventory") hotbar.set(packet.slot, packet.item); });
  let opened: any[] = [];
  client.on("container_open", (packet: any) => opened.push(packet));
  let runtimeId: bigint | undefined;
  client.once("start_game", (packet: any) => { runtimeId = packet.runtime_entity_id; });
  const spawn = once(client, "spawn", {signal: AbortSignal.timeout(30_000)});
  client.connect();
  await spawn;
  client.queue("set_local_player_as_initialized", {runtime_entity_id: runtimeId});
  // Until the client reports the end of its loading screen, the server ignores its clicks.
  for (const type of [1, 2]) client.queue("serverbound_loading_screen", {type});
  await bds.exec(`gamemode survival ${username}`);
  // Report the position every tick, as a real client does, and acknowledge teleports.
  let position = {x: 8.5, y: -58.38, z: 10.5}, teleported = false, tick = 0n, sneaking = false;
  client.on("move_player", (packet: any) => { if (BigInt(packet.runtime_id) === BigInt(runtimeId!)) { position = packet.position; teleported = true; } });
  timer = setInterval(() => {
    client.queue("player_auth_input", {
      pitch: 20, yaw: 0, position, move_vector: {x: 0, z: 0}, head_yaw: 0, input_data: [...teleported ? ["handled_teleport"] : [], ...sneaking ? ["start_sneaking", "sneaking", "sneak_down", "sneak_current_raw"] : ["stop_sneaking"]], input_mode: "mouse", play_mode: "normal",
      interaction_model: "crosshair", interact_rotation: {x: 20, z: 0}, tick: tick++, delta: {x: 0, y: 0, z: 0},
      analogue_move_vector: {x: 0, z: 0}, camera_orientation: {x: 0, y: 0, z: 1}, raw_move_vector: {x: 0, z: 0},
    });
    teleported = false;
  }, 50);

  const runtimeIds = new Map<number, number>();
  client.on("update_block", (packet: any) => { if (packet.position.y === -60 && packet.position.z === 12 && packet.layer === 0) runtimeIds.set(packet.position.x, packet.block_runtime_id); });

  const results: Record<string, unknown> = {};
  for (const [name, {x, block, item, sneak = false}] of Object.entries(trials)) {
    await bds.exec(`clear ${username}`);
    if (item) await bds.exec(`give ${username} ${item}`);
    // The click has to name the runtime ID of the block, which the client learns when the block changes.
    await bds.exec(`tp ${username} ${x + 0.5} -60 10.5 0 20`);
    sneaking = sneak;
    // Right after joining, the client has no chunks yet and gets no updates.
    for (let attempt = 0; ; attempt++) {
      await bds.exec(`fill ${x} -60 11 ${x} -60 12 air`);
      await delay(300);
      runtimeIds.delete(x);
      await bds.exec(`setblock ${x} -60 12 ${block}`);
      await delay(300);
      if (runtimeIds.has(x)) break;
      if (attempt === 20) throw Error("the client received no block update");
    }
    await delay(1000);
    const from = bds.log.length;
    opened = [];
    const target = {x, y: -60, z: 12};
    client.queue("player_action", {runtime_entity_id: runtimeId, action: "start_item_use_on", position: target, result_position: {...target, z: 11}, face: 2});
    client.queue("inventory_transaction", {transaction: {
      legacy: {legacy_request_id: 0}, transaction_type: "item_use", actions: [],
      transaction_data: {
        action_type: "click_block", trigger_type: "player_input", block_position: target, face: 2, hotbar_slot: 0, hand: "main_hand",
        held_item: hotbar.get(0), player_pos: position, click_pos: {x: 0.5, y: 0.5, z: 0},
        block_runtime_id: runtimeIds.get(x), client_prediction: "success", client_cooldown_state: "off",
      },
    }});
    await delay(1500);
    results[name] = {screen: opened.map(packet => packet.window_type), events: jsonLines(bds.log, "CLIENT_EVENT", from),
      ...(sneak && {placed: (await bds.exec(`testforblock ${x} -60 11 stone`)).result?.successCount === 1})};
    for (const {window_id, window_type} of opened) client.queue("container_close", {window_id, window_type, server: false});
    await delay(500);
  }
  console.log(JSON.stringify(results, null, 2));
  if (process.env.JE2BE_BLOCK_NBT_RESULTS) writeFileSync(join(process.env.JE2BE_BLOCK_NBT_RESULTS, "results.client.json"), JSON.stringify(results, null, 2) + "\n");
} catch (error) {
  console.error(bds?.log.slice(-30).join("\n"));
  throw error;
} finally {
  clearInterval(timer);
  client?.close();
  await bds?.stop();
  rmSync(scratch, {recursive: true, force: true});
}
