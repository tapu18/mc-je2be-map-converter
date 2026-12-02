// Minimal offline loopback client for the unsigned command path in Java 26.3.
import { readFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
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

export class ClickClient {
  private readonly socket: Socket;
  private readonly ids: PacketIds;
  private phase: Phase = "handshake";
  private compression = -1;
  private incoming: Buffer = Buffer.alloc(0);
  private ticking?: ReturnType<typeof setInterval>;
  readonly messages: Buffer[] = [];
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

  static connect(name: string) {
    const props = readFileSync(join(paths.javaServer, "server.properties"), "utf8");
    const port = Number(/^server-port=(\d+)$/m.exec(props)?.[1]);
    if (!port) throw new Error("Missing Java server port");
    const ids = JSON.parse(readFileSync(join(dirname(paths.commandsReport), "packets.json"), "utf8")) as PacketIds;
    const socket = createConnection(port, "127.0.0.1");
    const client = new ClickClient(socket, ids);
    const portBytes = Buffer.alloc(2);
    portBytes.writeUInt16BE(port);
    client.send("intention", varInt(protocolVersion), utf8("localhost"), portBytes, varInt(2));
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
        this.ticking = setInterval(() => this.send("client_tick_end"), 50);
      }
      if (is("keep_alive")) this.send("keep_alive", data);
    } else if (this.phase === "play") {
      if (is("player_position")) {
        // The fixture teleports to absolute coordinates. The acknowledgement echoes position and rotation.
        const { size } = readVarInt(data)!;
        this.send("accept_teleportation", data.subarray(0, size + 24), data.subarray(size + 48, size + 56));
      }
      if (is("keep_alive")) this.send("keep_alive", data);
      if (is("system_chat")) this.messages.push(data);
    }
  }
}
