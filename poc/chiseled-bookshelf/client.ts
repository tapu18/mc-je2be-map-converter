// BDS の安定版 API で素手による取り出しを観測する接続クライアント。GameTest は使用しない。
import { once } from "node:events";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BedrockServer } from "../../packages/bridge/src/bedrock.ts";
import { paths } from "../../packages/bridge/src/paths.ts";
import { jsonLines, waitForLog } from "../../packages/bridge/src/poc-kit.ts";
import { freeUdpPort } from "../../packages/bridge/src/resources.ts";

const require = createRequire(import.meta.url);
const { createVanillaClient } = require("bedrock-protocol/tools/vanillaClient.js");
const username = "ShelfProbe", version = "1.26.70";

const script = `
import { ItemStack, system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const target = {x: 8, y: -60, z: 12};
const state = () => dim().getBlock(target).permutation.getState("books_stored");
const describe = stack => {
  const book = stack?.getComponent("minecraft:book");
  return book ? {author: book.author, title: book.title} : null;
};
const log = value => console.log("SHELF_CLIENT " + JSON.stringify(value));
world.beforeEvents.playerInteractWithBlock.subscribe(event => {
  if (event.block.typeId === "minecraft:chiseled_bookshelf")
    log({phase: "before", held: describe(event.itemStack), state: state()});
});
world.afterEvents.playerInteractWithBlock.subscribe(event => {
  if (event.block.typeId === "minecraft:chiseled_bookshelf")
    log({phase: "after", before: describe(event.beforeItemStack), held: describe(event.itemStack), state: state()});
});
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "probe:give" && id !== "probe:status") return;
  const player = world.getAllPlayers()[0];
  const inventory = player.getComponent("minecraft:inventory").container;
  if (id === "probe:give") {
    const stack = new ItemStack("minecraft:writable_book");
    const book = stack.getComponent("minecraft:book");
    book.setContents(["Example"]);
    book.signBook("Title " + message, "Author " + message);
    inventory.setItem(0, stack);
  }
  if (id === "probe:status") {
    const books = Array.from({length: inventory.size}, (_, slot) => describe(inventory.getItem(slot))).filter(Boolean);
    const drops = dim().getEntities({type: "minecraft:item", location: target, maxDistance: 3})
      .map(item => describe(item.getComponent("minecraft:item").itemStack)).filter(Boolean);
    log({phase: "status", request: message, state: state(), books, drops});
  }
});
`;

const scratch = mkdtempSync(join(tmpdir(), "je2be-shelf-client-"));
let bds: BedrockServer | undefined, client: any, timer: NodeJS.Timeout | undefined;
try {
  const bedrock = join(scratch, "bedrock"), pack = join(scratch, "pack");
  cpSync(paths.bedrockServer, bedrock, {recursive: true, filter: source => !["worlds", ".je2be.lock"].includes(basename(source))});
  symlinkSync(join(paths.servers, "tools"), join(scratch, "tools"));
  Object.assign(paths, {bedrockServer: bedrock, servers: scratch});
  mkdirSync(join(pack, "scripts"), {recursive: true});
  const manifest = {
    format_version: 2,
    header: {name: "Shelf client probe", description: "Issue #1037", uuid: "86a11cd1-6d6f-492f-a3c3-6f65bf4d008f", version: [0, 1, 0], min_engine_version: [1, 26, 70]},
    modules: [{type: "script", language: "javascript", uuid: "cede34a8-cf55-476b-80fd-036b830d9173", version: [0, 1, 0], entry: "scripts/main.js"}],
    dependencies: [{module_name: "@minecraft/server", version: "2.11.0"}],
  };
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
  let position = {x: 8.5, y: -58.38, z: 10.5}, teleported = false, tick = 0n;
  client.on("move_player", (packet: any) => { if (BigInt(packet.runtime_id) === BigInt(runtimeId!)) { position = packet.position; teleported = true; } });
  timer = setInterval(() => {
    client.queue("player_auth_input", {
      pitch: 20, yaw: 0, position, move_vector: {x: 0, z: 0}, head_yaw: 0, input_data: [...teleported ? ["handled_teleport"] : []], input_mode: "mouse", play_mode: "normal",
      interaction_model: "crosshair", interact_rotation: {x: 20, z: 0}, tick: tick++, delta: {x: 0, y: 0, z: 0},
      analogue_move_vector: {x: 0, z: 0}, camera_orientation: {x: 0, y: 0, z: 1}, raw_move_vector: {x: 0, z: 0},
    });
    teleported = false;
  }, 50);

  const target = {x: 8, y: -60, z: 12};
  let blockRuntimeId: number | undefined;
  client.on("update_block", (packet: any) => {
    const {x, y, z} = packet.position;
    if (x === target.x && y === target.y && z === target.z && packet.layer === 0) blockRuntimeId = packet.block_runtime_id;
  });
  await bds.exec("fill 6 -61 8 10 -61 13 stone");
  await bds.exec(`tp ${username} 8.5 -60 10.5 0 20`);
  const placed = 'setblock 8 -60 12 chiseled_bookshelf ["direction"=2]';
  for (let attempt = 0; ; attempt++) {
    await bds.exec("setblock 8 -60 12 air");
    await delay(300);
    blockRuntimeId = undefined;
    await bds.exec(placed);
    await delay(300);
    if (blockRuntimeId !== undefined) break;
    if (attempt === 20) throw Error("the client received no bookshelf update");
  }
  await delay(1000);
  const results: Record<string, unknown> = {};
  for (const [label, author, expected] of [["insert", "A", 2], ["remove with empty hand", "", 0], ["reinsert same slot", "B", 2]] as const) {
    if (author) {
      bds.console(`scriptevent probe:give ${author}`);
      await delay(700);
    }
    for (let attempt = 0; ; attempt++) {
      const from = bds.log.length;
      client.queue("player_action", {runtime_entity_id: runtimeId, action: "start_item_use_on", position: target, result_position: {...target, z: 11}, face: 2});
      client.queue("inventory_transaction", {transaction: {
        legacy: {legacy_request_id: 0}, transaction_type: "item_use", actions: [],
        transaction_data: {
          action_type: "click_block", trigger_type: "player_input", block_position: target, face: 2, hotbar_slot: 0, hand: "main_hand",
          held_item: hotbar.get(0), player_pos: position, click_pos: {x: 0.5, y: 0.78, z: 0},
          block_runtime_id: blockRuntimeId, client_prediction: "success", client_cooldown_state: "off",
        },
      }});
      await delay(700);
      const request = String(attempt);
      bds.console(`scriptevent probe:status ${request}`);
      await waitForLog(bds.log, line => line.includes(`SHELF_CLIENT {"phase":"status","request":"${request}"`), 5_000, from);
      const trial = jsonLines<{phase: string; state: number; request?: string}>(bds.log, "SHELF_CLIENT", from);
      const status = trial.at(-1)!;
      if (status.state === expected) {
        delete status.request;
        results[label] = trial;
        break;
      }
      if (attempt === 3 || trial.length > 1) throw Error(`${label}: ${JSON.stringify(trial)}`);
    }
  }
  console.log(JSON.stringify(results, null, 2));
} catch (error) {
  console.error(bds?.log.slice(-30).join("\n"));
  throw error;
} finally {
  clearInterval(timer);
  client?.close();
  await bds?.stop();
  rmSync(scratch, {recursive: true, force: true});
}
