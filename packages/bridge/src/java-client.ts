// Java 版サーバーに接続する最小のクライアント。Carpet の偽プレイヤーにはないコンテナ画面の操作（クラフトなど）に使う（#1633）。
// パケットの番号は、固定版のデータ生成のレポート（packets.json）から読む。読むパケットは進行に要るものだけで、ほかは捨てる。
import AdmZip from "adm-zip";
import { readFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { paths } from "./paths.ts";

type State = "handshake" | "login" | "configuration" | "play";
type Bound = "clientbound" | "serverbound";
type Ids = Record<State, Record<Bound, Record<string, { protocol_id: number }>>>;

const varint = (value: number): Buffer => {
  const bytes: number[] = [];
  let rest = value >>> 0;
  do { bytes.push(rest & 0x7f | (rest > 0x7f ? 0x80 : 0)); rest >>>= 7; } while (rest);
  return Buffer.from(bytes);
};
/** The value and the offset after it, or undefined when the buffer ends inside it. */
function readVarint(buffer: Buffer, at = 0): [value: number, next: number] | undefined {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = buffer[at++];
    if (byte === undefined) return undefined;
    value |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) return [value, at];
  }
  throw new Error("java client: varint is too long");
}
const string = (value: string): Buffer => Buffer.concat([varint(Buffer.byteLength(value)), Buffer.from(value)]);
const short = (value: number): Buffer => { const b = Buffer.alloc(2); b.writeInt16BE(value); return b; };
const float = (value: number): Buffer => { const b = Buffer.alloc(4); b.writeFloatBE(value); return b; };
const blockPosition = ([x, y, z]: readonly [number, number, number]): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE((BigInt(x) & 0x3ffffffn) << 38n | (BigInt(z) & 0x3ffffffn) << 12n | BigInt(y) & 0xfffn);
  return b;
};

export class JavaClient {
  readonly #socket: Socket;
  readonly #ids: Ids;
  #state: State = "handshake";
  #compression = -1;
  #buffer = Buffer.alloc(0);
  #sequence = 0;
  #window = 0;
  #error: Error | undefined;
  #joined = false;

  private constructor(socket: Socket, ids: Ids) {
    this.#socket = socket;
    this.#ids = ids;
    socket.on("data", (data: Buffer) => {
      try { this.#receive(data); } catch (error) { this.#error ??= error as Error; socket.destroy(); }
    });
    socket.on("error", error => { this.#error ??= error; });
    socket.on("close", () => { this.#error ??= new Error("java client: the server closed the connection"); });
  }

  /** Join the running server of the fixed version. Returns once the player is in the world. */
  static async join(port: number, name: string): Promise<JavaClient> {
    const ids = JSON.parse(readFileSync(join(dirname(paths.blocksReport), "packets.json"), "utf8")) as Ids;
    const { protocol_version: protocol } = JSON.parse(new AdmZip(join(paths.javaServer, "server.jar")).readAsText("version.json")) as { protocol_version: number };
    const client = new JavaClient(connect(port, "127.0.0.1"), ids);
    client.#send("intention", varint(protocol), string("127.0.0.1"), short(port << 16 >> 16), varint(2));
    client.#state = "login";
    client.#send("hello", string(name), Buffer.alloc(16));
    await client.#until(() => client.#joined, "join");
    client.#send("player_loaded");
    return client;
  }

  leave(): void { this.#socket.destroy(); }

  /** Right-click the top of a block, and wait for its screen. */
  async openBlock(at: readonly [number, number, number]): Promise<void> {
    this.#window = 0;
    this.#send("use_item_on", varint(0), blockPosition(at), varint(1), float(0.5), float(1), float(0.5), Buffer.from([0, 0]), varint(++this.#sequence));
    await this.#until(() => this.#window !== 0, "screen");
  }
  closeScreen(): void {
    this.#send("container_close", varint(this.#window));
    this.#window = 0;
  }
  /** Click a slot of the open screen, or of the player's own inventory screen. The server resends what a client would predict. */
  click(slot: number, button: "left" | "right" | "shift" | "throw" = "left"): void {
    this.#send("container_click", varint(this.#window), varint(0), short(slot), Buffer.from([button === "right" || button === "throw" ? 1 : 0]), varint(button === "shift" ? 1 : button === "throw" ? 4 : 0), varint(0), Buffer.from([0]));
  }

  async #until(done: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (!done()) {
      if (this.#error) throw this.#error;
      if (Date.now() > deadline) throw new Error(`java client: no ${what}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }

  #send(name: string, ...parts: Buffer[]): void {
    const id = this.#ids[this.#state].serverbound[`minecraft:${name}`];
    if (!id) throw new Error(`java client: no packet ${this.#state} ${name}`);
    let body = Buffer.concat([varint(id.protocol_id), ...parts]);
    if (this.#compression >= 0) body = body.length >= this.#compression ? Buffer.concat([varint(body.length), deflateSync(body)]) : Buffer.concat([varint(0), body]);
    this.#socket.write(Buffer.concat([varint(body.length), body]));
  }

  #receive(data: Buffer): void {
    this.#buffer = Buffer.concat([this.#buffer, data]);
    for (;;) {
      const length = readVarint(this.#buffer);
      if (!length || this.#buffer.length < length[1] + length[0]) return;
      let packet = this.#buffer.subarray(length[1], length[1] + length[0]);
      this.#buffer = this.#buffer.subarray(length[1] + length[0]);
      if (this.#compression >= 0) {
        const [size, at] = readVarint(packet)!;
        packet = size ? inflateSync(packet.subarray(at)) : packet.subarray(at);
      }
      const [id, at] = readVarint(packet)!;
      const name = Object.entries(this.#ids[this.#state].clientbound).find(([, { protocol_id }]) => protocol_id === id)?.[0];
      this.#handle(name?.replace("minecraft:", "") ?? "", packet.subarray(at));
    }
  }

  #handle(name: string, body: Buffer): void {
    if (name === "login_disconnect" || name === "disconnect") throw new Error(`java client: ${this.#state} ${name}: ${body.toString("utf8")}`);
    if (name === "keep_alive") return this.#send("keep_alive", body);
    if (name === "ping") return this.#send("pong", body);
    if (name === "login_compression") this.#compression = readVarint(body)![0];
    else if (name === "login_finished") {
      this.#send("login_acknowledged");
      this.#state = "configuration";
      // Language, view distance, chat, colors, skin parts, main hand, text filtering, server listing, particles.
      this.#send("client_information", string("en_us"), Buffer.from([4, 0, 1, 0, 1, 0, 1, 0]));
    } else if (name === "select_known_packs") this.#send("select_known_packs", varint(0));
    else if (name === "finish_configuration") {
      this.#send("finish_configuration");
      this.#state = "play";
    } else if (name === "player_position") {
      // The answer repeats the position and the rotation, which has the velocity before it. Teleports are absolute here.
      const [id, at] = readVarint(body)!;
      this.#send("accept_teleportation", varint(id), body.subarray(at, at + 24), body.subarray(at + 48, at + 56));
      this.#joined = true;
    } else if (name === "chunk_batch_finished") this.#send("chunk_batch_received", float(20));
    else if (name === "open_screen") this.#window = readVarint(body)![0];
  }
}
