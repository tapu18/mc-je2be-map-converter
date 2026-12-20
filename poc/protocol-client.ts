// 接続クライアント（bedrock-protocol）で BDS に参加するプレイヤー。GameTest の擬似プレイヤーと違い、Beta APIs を使わない。
// bedrock-protocol は依存に入れていない。使う PoC の実行方法は、それぞれの実測の文書を参照（#1064、#1137）。CI では流さない。
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { paths } from "../packages/bridge/src/paths.ts";
import { freeUdpPort } from "../packages/bridge/src/resources.ts";
import { acquireServerTestLock } from "../packages/bridge/src/server-test-lock.ts";

const require = createRequire(import.meta.url);
const { createVanillaClient } = require("bedrock-protocol/tools/vanillaClient.js");
const version = "1.26.70";

/**
 * bedrock-protocol signs in with random device IDs, and BDS then treats a player who joins again as a new one. A real
 * client keeps its identity. `index` tells the players of one server apart.
 */
const identity = (index: number) => {
  const id = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
  return {SelfSignedId: id, DeviceId: id, ClientRandomId: index + 1};
};

export class ProtocolClient {
  readonly name: string;
  readonly #index: number;
  /** Receives every packet the server sends to this player. */
  readonly #received: ((name: string, packet: any) => void) | undefined;
  #client: any;
  #timer: NodeJS.Timeout | undefined;
  #runtimeId: bigint | undefined;
  #position = {x: 0, y: 0, z: 0};
  #rotation = {pitch: 0, yaw: 0, head_yaw: 0};
  #teleported = false;
  #changing = false;
  #tick = 0n;

  constructor(name: string, index: number, received?: (name: string, packet: any) => void) {
    this.name = name;
    this.#index = index;
    this.#received = received;
  }

  get position() { return this.#position; }
  queue(name: string, packet: unknown): void { this.#client.queue(name, packet); }

  async join(port: number): Promise<void> {
    const client = this.#client = createVanillaClient({host: "127.0.0.1", port, username: this.name, offline: true, transport: "nethernet", version, connectTimeout: 20_000, skinData: identity(this.#index)});
    client.on("error", (error: unknown) => console.error(`${this.name}: ${error}`));
    const acceptPacks = () => client.write("resource_pack_client_response", {response_status: "completed", response_status_name: "resourcepackstackfinished", resourcepackids: []});
    client.once("resource_packs_info", () => {
      client.once("resource_pack_stack", acceptPacks);
      acceptPacks();
      client.queue("client_cache_status", {enabled: false});
      client.queue("request_chunk_radius", {chunk_radius: 4});
    });
    client.once("start_game", (packet: any) => { this.#runtimeId = packet.runtime_entity_id; this.#position = packet.player_position; });
    if (this.#received) client.on("packet", ({data}: any) => this.#received!(data.name, data.params));
    client.on("move_player", (packet: any) => { if (BigInt(packet.runtime_id) === BigInt(this.#runtimeId!)) {
      // A real client turns as the server says, and sends that rotation from then on.
      this.#position = packet.position;
      this.#rotation = {pitch: packet.pitch, yaw: packet.yaw, head_yaw: packet.head_yaw};
      this.#teleported = true;
    } });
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
    // `events.once` would also end on an error event, which a packet the protocol data cannot read raises.
    const spawn = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`${this.name} did not spawn`)), 30_000);
      client.once("spawn", () => { clearTimeout(timer); resolve(); });
    });
    client.connect();
    await spawn;
    client.queue("set_local_player_as_initialized", {runtime_entity_id: this.#runtimeId});
    loading(1);
    loading(2);
    this.#timer = setInterval(() => {
      if (this.#changing) return;
      client.queue("player_auth_input", {
        ...this.#rotation, position: this.#position, move_vector: {x: 0, z: 0}, input_data: this.#teleported ? ["handled_teleport"] : [], input_mode: "mouse", play_mode: "normal",
        interaction_model: "crosshair", interact_rotation: {x: 0, z: 0}, tick: this.#tick++, delta: {x: 0, y: 0, z: 0},
        analogue_move_vector: {x: 0, z: 0}, camera_orientation: {x: 0, y: 0, z: 1}, raw_move_vector: {x: 0, z: 0},
      });
      this.#teleported = false;
    }, 50);
  }

  leave(): void {
    clearInterval(this.#timer);
    this.#client?.close();
  }
}

/**
 * Point `paths` at copies of the servers whose BDS accepts local protocol clients, so the worktree's servers stay as they are.
 * Call before starting any server. It waits for the server tests of other worktrees, as those do (#1146).
 */
export async function prepareClientServers(): Promise<{port: () => number; dispose: () => void}> {
  const release = await acquireServerTestLock();
  const scratch = mkdtempSync(join(tmpdir(), "je2be-protocol-client-"));
  const bedrock = join(scratch, "bedrock"), java = join(scratch, "java"), properties = join(bedrock, "server.properties");
  cpSync(paths.bedrockServer, bedrock, {recursive: true, filter: source => !["worlds", ".je2be.lock"].includes(basename(source))});
  mkdirSync(java);
  for (const file of ["server.jar", "eula.txt"]) copyFileSync(join(paths.javaServer, file), join(java, file));
  symlinkSync(join(paths.servers, "tools"), join(scratch, "tools"));
  Object.assign(paths, {bedrockServer: bedrock, javaServer: java, servers: scratch});
  const udpPort = await freeUdpPort("udp4");
  writeFileSync(properties, readFileSync(properties, "utf8").replace(/^transport=.*$/m, "transport=nethernet")
    .replace(/^server-ip=.*$/m, "server-ip=127.0.0.1").replace(/^server-udp-ports=.*$/m, `server-udp-ports=${udpPort}`));
  return {
    /** BDS gets its port when it starts. */
    port: () => Number(/^server-port=(\d+)$/m.exec(readFileSync(properties, "utf8"))![1]),
    dispose: () => { rmSync(scratch, {recursive: true, force: true}); release(); },
  };
}
