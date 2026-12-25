// Minimal offline loopback client for the unsigned command path in Java 26.3.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import type { JavaServer } from "../../packages/bridge/src/java.ts";
import { paths } from "../../packages/bridge/src/paths.ts";

const protocolVersion = 777; // version.json in the fixed Java server jar
type Phase = "handshake" | "login" | "configuration" | "play";
type Direction = "clientbound" | "serverbound";
type PacketIds = Record<Phase, Record<Direction, Record<string, { protocol_id: number }>>>;

function varInt(value: number): Buffer {
  const result = [];
  while (value >= 128) {
    result.push((value & 127) | 128);
    value >>>= 7;
  }
  return Buffer.from([...result, value]);
}

function readVarInt(bytes: Buffer): { value: number; size: number } | undefined {
  let value = 0;
  for (let i = 0; i < Math.min(bytes.length, 5); i++) {
    const byte = bytes[i]!;
    value |= (byte & 127) << (7 * i);
    if (byte < 128) return { value, size: i + 1 };
  }
  if (bytes.length >= 5) throw new Error("Invalid Java VarInt");
}

function utf8(value: string): Buffer {
  const bytes = Buffer.from(value);
  return Buffer.concat([varInt(bytes.length), bytes]);
}

function blockPosition([x, y, z]: readonly [number, number, number]): Buffer {
  const block = Buffer.alloc(8);
  block.writeBigInt64BE(BigInt.asIntN(64, (BigInt.asIntN(26, BigInt(x)) & 0x3ffffffn) << 38n | (BigInt.asIntN(26, BigInt(z)) & 0x3ffffffn) << 12n | (BigInt(y) & 0xfffn)));
  return block;
}

export class ClickClient {
  private readonly socket: Socket;
  private readonly ids: PacketIds;
  private phase: Phase = "handshake";
  private compression = -1;
  private incoming: Buffer = Buffer.alloc(0);
  private ticking?: ReturnType<typeof setInterval>;
  readonly messages: Buffer[] = [];
  /** Texts set by `title`, by the packet that carried them. */
  readonly titles: { packet: string; data: Buffer }[] = [];
  private protocol = protocolVersion;
  /** Block interaction sequences acknowledged by the server. */
  acknowledged = 0;
  error?: Error;

  private constructor(socket: Socket, ids: PacketIds) {
    this.socket = socket;
    this.ids = ids;
    socket.on("error", error => { this.error = error; });
    socket.on("close", () => { clearInterval(this.ticking); });
    socket.on("data", chunk => {
      try {
        if (!Buffer.isBuffer(chunk)) throw new Error("The Java connection must use binary reads");
        this.receive(chunk);
      } catch (error) {
        this.error = error as Error;
        this.close();
      }
    });
  }

  /** Defaults to the fixed server. Another release passes its server directory, packets report and protocol. */
  static connect(name: string, server: {directory: string; packets: string; protocol: number} = {directory: paths.javaServer, packets: join(dirname(paths.commandsReport), "packets.json"), protocol: protocolVersion}) {
    const props = readFileSync(join(server.directory, "server.properties"), "utf8");
    const port = Number(/^server-port=(\d+)$/m.exec(props)?.[1]);
    if (!port) throw new Error("Missing Java server port");
    const ids = JSON.parse(readFileSync(server.packets, "utf8")) as PacketIds;
    const socket = createConnection(port, "127.0.0.1");
    const client = new ClickClient(socket, ids);
    client.protocol = server.protocol;
    const portBytes = Buffer.alloc(2);
    portBytes.writeUInt16BE(port);
    client.send("intention", varInt(server.protocol), utf8("localhost"), portBytes, varInt(2));
    client.phase = "login";
    client.send("hello", utf8(name), Buffer.alloc(16));
    return client;
  }

  close() {
    clearInterval(this.ticking);
    this.socket.destroy();
  }

  command(command: string) {
    if (this.error) throw this.error;
    this.send("chat_command", utf8(command));
  }

  /** Right-click a block with the main hand. Cursor is relative to the block origin. */
  useItemOn(pos: readonly [number, number, number], face: number, cursor: readonly [number, number, number] = [0.5, 0.5, 0.5]) {
    if (this.error) throw this.error;
    const floats = Buffer.alloc(12);
    cursor.forEach((v, i) => floats.writeFloatBE(v, i * 4));
    this.send("use_item_on", varInt(0), blockPosition(pos), varInt(face), floats, Buffer.from([0, 0]), varInt(++this.sequence));
  }

  /** Start digging a block from its top. The server breaks it at once when one tick is enough. */
  startDigging(pos: readonly [number, number, number]) {
    if (this.error) throw this.error;
    this.send("player_action", varInt(0), blockPosition(pos), Buffer.from([1]), varInt(++this.sequence));
  }

  /** Use the main-hand item in the air. */
  useItem() {
    if (this.error) throw this.error;
    this.send("use_item", varInt(0), varInt(++this.sequence), Buffer.alloc(8));
  }

  /** Leave the death screen. */
  respawn() {
    if (this.error) throw this.error;
    this.send("client_command", varInt(0));
    this.send("player_loaded");
  }

  private sequence = 0;

  private id(direction: Direction, name: string) {
    return this.ids[this.phase][direction]?.[`minecraft:${name}`]?.protocol_id;
  }

  private send(name: string, ...payload: Buffer[]) {
    const id = this.id("serverbound", name);
    if (id === undefined) throw new Error(`Unknown Java packet ${this.phase}/${name}`);
    let data = Buffer.concat([varInt(id), ...payload]);
    if (this.compression >= 0) {
      data = data.length >= this.compression
        ? Buffer.concat([varInt(data.length), deflateSync(data)])
        : Buffer.concat([varInt(0), data]);
    }
    this.socket.write(Buffer.concat([varInt(data.length), data]));
  }

  private receive(chunk: Buffer) {
    this.incoming = Buffer.concat([this.incoming, chunk]);
    for (;;) {
      const length = readVarInt(this.incoming);
      if (!length || this.incoming.length < length.size + length.value) return;
      let data = this.incoming.subarray(length.size, length.size + length.value);
      this.incoming = this.incoming.subarray(length.size + length.value);
      if (this.compression >= 0) {
        const size = readVarInt(data)!;
        data = data.subarray(size.size);
        if (size.value) data = inflateSync(data);
      }
      const id = readVarInt(data)!;
      this.handle(id.value, data.subarray(id.size));
    }
  }

  private handle(id: number, data: Buffer) {
    const is = (name: string) => id === this.id("clientbound", name);
    if (this.phase === "play" && is("block_changed_ack")) this.acknowledged++;
    if (is("disconnect") || is("login_disconnect")) throw new Error(`Java disconnected: ${data}`);
    if (this.phase === "login") {
      if (is("login_compression")) this.compression = readVarInt(data)!.value;
      if (is("login_finished")) {
        this.send("login_acknowledged");
        this.phase = "configuration";
      }
    } else if (this.phase === "configuration") {
      if (is("select_known_packs")) this.send("select_known_packs", data);
      if (is("finish_configuration")) {
        this.send("finish_configuration");
        this.phase = "play";
        this.send("player_loaded");
        this.ticking = setInterval(() => this.send("client_tick_end"), 50);
      }
      if (is("keep_alive")) this.send("keep_alive", data);
    } else if (this.phase === "play") {
      if (is("player_position")) {
        // The fixture teleports to absolute coordinates. The acknowledgement echoes position and rotation.
        const { size } = readVarInt(data)!;
        // Java 26.2 (protocol 776) acknowledges with the teleport ID only.
        if (this.protocol < 777) this.send("accept_teleportation", data.subarray(0, size));
        else this.send("accept_teleportation", data.subarray(0, size + 24), data.subarray(size + 48, size + 56));
      }
      if (is("keep_alive")) this.send("keep_alive", data);
      if (is("system_chat")) this.messages.push(data);
      for (const packet of ["set_title_text", "set_subtitle_text", "set_action_bar_text"]) if (is(packet)) this.titles.push({ packet, data });
    }
  }
}

function offlineProfile(name: string) {
  const bytes = createHash("md5").update("OfflinePlayer:" + name).digest();
  bytes[6] = (bytes[6]! & 15) | 48; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return {name, uuid: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-")};
}

/** Whitelist the offline bot, connect it and wait until it is in the world. */
export async function withBot<T>(java: JavaServer, bot: string, server: Parameters<typeof ClickClient.connect>[1], body: (client: ClickClient) => Promise<T>): Promise<T> {
  const whitelist = join(dirname(java.worldDirectory), "whitelist.json");
  const previous = existsSync(whitelist) ? readFileSync(whitelist, "utf8") : undefined;
  writeFileSync(whitelist, JSON.stringify([...JSON.parse(previous ?? "[]"), offlineProfile(bot)]));
  try {
    await java.exec("whitelist reload"); await java.exec("whitelist on");
    const client = ClickClient.connect(bot, server);
    try {
      const deadline = Date.now() + 15_000;
      while (!(await java.exec(`execute if entity ${bot}`)).includes("Test passed")) {
        if (client.error) throw client.error;
        if (Date.now() > deadline) throw new Error(`${bot} did not join`);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return await body(client);
    } finally { client.close(); }
  } finally {
    if (previous === undefined) rmSync(whitelist, {force: true}); else writeFileSync(whitelist, previous);
  }
}
