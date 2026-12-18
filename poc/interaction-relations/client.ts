// #1064: Beta APIs 無効の BDS に接続クライアント2人を参加させ、実際のクリックで照合する。GameTest は使わない。CI では流さない。
// 実行方法は docs/findings/04-Script-API/1064-interaction-click-relations.md。
import assert from "node:assert/strict";
import { once } from "node:events";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readBedrockLevelDat } from "@je2be/core";
import { BedrockServer } from "../../packages/bridge/src/bedrock.ts";
import { paths } from "../../packages/bridge/src/paths.ts";
import { waitBedrockTicks } from "../../packages/bridge/src/poc-kit.ts";
import { freeUdpPort } from "../../packages/bridge/src/resources.ts";
import { buildConvertedWorld } from "../../packages/bridge/src/scenario/run.ts";
import { bedrockConsole, observe, pad, players, scenario, stands, type Observations, type PlayerName } from "./world.ts";

const require = createRequire(import.meta.url);
const { createVanillaClient } = require("bedrock-protocol/tools/vanillaClient.js");
const version = "1.26.70", eye = 1.62;

/**
 * bedrock-protocol signs in with random device IDs, and BDS then treats a player who joins again as a new one. A real
 * client keeps its identity.
 */
const identity = (name: PlayerName) => {
  const id = `00000000-0000-4000-8000-00000000000${players.indexOf(name) + 1}`;
  return {SelfSignedId: id, DeviceId: id, ClientRandomId: players.indexOf(name) + 1};
};

class Client {
  readonly name: PlayerName;
  #client: any;
  #timer: NodeJS.Timeout | undefined;
  #runtimeId: bigint | undefined;
  #position = {x: 0, y: 0, z: 0};
  #teleported = false;
  #changing = false;
  #tick = 0n;
  /** Runtime ID of the interaction, which the server sends when it comes into view. */
  #interaction: bigint | undefined;

  constructor(name: PlayerName) { this.name = name; }

  async join(port: number): Promise<void> {
    const client = this.#client = createVanillaClient({host: "127.0.0.1", port, username: this.name, offline: true, transport: "nethernet", version, connectTimeout: 20_000, skinData: identity(this.name)});
    client.on("error", (error: unknown) => console.error(this.name, error));
    const acceptPacks = () => client.write("resource_pack_client_response", {response_status: "completed", response_status_name: "resourcepackstackfinished", resourcepackids: []});
    client.once("resource_packs_info", () => {
      client.once("resource_pack_stack", acceptPacks);
      acceptPacks();
      client.queue("client_cache_status", {enabled: false});
      client.queue("request_chunk_radius", {chunk_radius: 4});
    });
    client.once("start_game", (packet: any) => { this.#runtimeId = packet.runtime_entity_id; this.#position = packet.player_position; });
    client.on("add_entity", (packet: any) => { if (packet.entity_type === "je2be:interaction") this.#interaction = packet.runtime_id; });
    client.on("move_player", (packet: any) => { if (BigInt(packet.runtime_id) === BigInt(this.#runtimeId!)) { this.#position = packet.position; this.#teleported = true; } });
    const loading = (type: number, id?: number) => client.queue("serverbound_loading_screen", {type, loading_screen_id: id});
    client.on("change_dimension", (packet: any) => {
      // A real client shows its loading screen, and moves again once the server reports the new spawn.
      this.#position = packet.position;
      this.#changing = true;
      loading(1, packet.loading_screen_id);
      client.once("play_status", () => {
        const at = {x: 0, y: 0, z: 0};
        client.queue("player_action", {runtime_entity_id: this.#runtimeId, action: "dimension_change_ack", position: at, result_position: at, face: 0});
        loading(2, packet.loading_screen_id);
        this.#changing = false;
      });
    });
    const spawn = once(client, "spawn", {signal: AbortSignal.timeout(30_000)});
    client.connect();
    await spawn;
    client.queue("set_local_player_as_initialized", {runtime_entity_id: this.#runtimeId});
    loading(1);
    loading(2);
    this.#timer = setInterval(() => {
      if (this.#changing) return;
      client.queue("player_auth_input", {
        pitch: 0, yaw: 0, position: this.#position, move_vector: {x: 0, z: 0}, head_yaw: 0, input_data: this.#teleported ? ["handled_teleport"] : [], input_mode: "mouse", play_mode: "normal",
        interaction_model: "crosshair", interact_rotation: {x: 0, z: 0}, tick: this.#tick++, delta: {x: 0, y: 0, z: 0},
        analogue_move_vector: {x: 0, z: 0}, camera_orientation: {x: 0, y: 0, z: 1}, raw_move_vector: {x: 0, z: 0},
      });
      this.#teleported = false;
    }, 50);
  }

  click(button: "right" | "left"): void {
    if (this.#interaction === undefined) throw Error(`${this.name} has not seen the interaction`);
    this.#client.queue("inventory_transaction", {transaction: {
      legacy: {legacy_request_id: 0}, transaction_type: "item_use_on_entity", actions: [],
      transaction_data: {
        entity_runtime_id: this.#interaction, action_type: button === "right" ? "interact" : "attack", hotbar_slot: 0, hand: "main_hand",
        held_item: {network_id: 0}, player_pos: this.#position, click_pos: {x: pad[0], y: pad[1] + 0.8, z: pad[2]},
      },
    }});
  }

  leave(): void {
    clearInterval(this.#timer);
    this.#client?.close();
  }
}

const scratch = mkdtempSync(join(tmpdir(), "je2be-relations-client-"));
const clients = new Map<PlayerName, Client>();
let converted: Awaited<ReturnType<typeof buildConvertedWorld>> | undefined, bds: BedrockServer | undefined;
try {
  const bedrock = join(scratch, "bedrock"), java = join(scratch, "java");
  cpSync(paths.bedrockServer, bedrock, {recursive: true, filter: source => !["worlds", ".je2be.lock"].includes(basename(source))});
  mkdirSync(java);
  for (const file of ["server.jar", "eula.txt"]) copyFileSync(join(paths.javaServer, file), join(java, file));
  symlinkSync(join(paths.servers, "tools"), join(scratch, "tools"));
  Object.assign(paths, {bedrockServer: bedrock, javaServer: java, servers: scratch});
  converted = await buildConvertedWorld(scenario, []);

  const properties = join(bedrock, "server.properties");
  const udpPort = await freeUdpPort("udp4");
  writeFileSync(properties, readFileSync(properties, "utf8").replace(/^transport=.*$/m, "transport=nethernet")
    .replace(/^server-ip=.*$/m, "server-ip=127.0.0.1").replace(/^server-udp-ports=.*$/m, `server-udp-ports=${udpPort}`));
  const server = bds = await BedrockServer.start({world: converted.world, worldSettings: "preserve", betaApis: false});
  await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "init");
  const port = Number(/^server-port=(\d+)$/m.exec(readFileSync(properties, "utf8"))![1]);

  const move = async (name: PlayerName, id: string) => {
    const to = stands[name].map((v, i) => i === 1 && id === "nether" ? 100 : v).join(" ");
    const response = await server.exec(`execute in ${id} run tp ${name} ${to}`);
    assert.equal(response.result?.successCount, 1, `${name} did not move: ${JSON.stringify(response)}`);
    await delay(3000);
    const there = await server.exec(`execute in ${id} positioned ${to} run testfor @a[name=${name},r=8]`);
    assert.equal(there.result?.successCount, 1, `${name} is not in ${id}`);
  };
  const join_ = async (name: PlayerName) => {
    const client = new Client(name);
    clients.set(name, client);
    await client.join(port);
    await server.exec(`gamemode survival ${name}`);
    await move(name, "overworld");
  };
  for (const name of players) await join_(name);
  const results: Observations = await observe({
    ...bedrockConsole(server),
    click: async (name, button) => { clients.get(name)!.click(button); await delay(500); await waitBedrockTicks(server, 5); },
    dimension: move,
    leave: async name => { clients.get(name)!.leave(); clients.delete(name); await server.waitForLog(line => line.includes("Player disconnected") && line.includes(name), 30_000, "disconnect"); await waitBedrockTicks(server, 5); },
    join: join_,
  });
  console.log(JSON.stringify(results, null, 2));
  assert.deepEqual(server.log.filter(line => line.includes("UNSUPPORTED") || line.includes("Experiment(s) active")), []);
  const experiments = readBedrockLevelDat(readFileSync(join(bedrock, "worlds", "je2be-test", "level.dat"))).root.tag.value.get("experiments");
  assert.equal((experiments?.type === "compound" ? experiments.value.get("gametest")?.value : undefined) ?? 0, 0);
  writeFileSync(new URL("./results.client.json", import.meta.url), JSON.stringify(results, null, 2) + "\n");
  assert.deepEqual(results, JSON.parse(readFileSync(new URL("./results.java.json", import.meta.url), "utf8")));
  console.log("matches Java");
} catch (error) {
  console.error(bds?.log.slice(-40).join("\n"));
  throw error;
} finally {
  for (const client of clients.values()) client.leave();
  await bds?.stop();
  if (converted) rmSync(converted.work, {recursive: true, force: true});
  rmSync(scratch, {recursive: true, force: true});
}
