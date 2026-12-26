import {createConnection, type Socket} from "node:net";
import {inflateSync} from "node:zlib";

const varint = (value: number): Buffer => {
  const bytes: number[] = [];
  do { bytes.push(value & 127 | (value > 127 ? 128 : 0)); value >>>= 7; } while (value);
  return Buffer.from(bytes);
};
/** The number at the start of the bytes and its length, or undefined when it is cut. */
function readVarint(bytes: Buffer, at = 0): [value: number, end: number] | undefined {
  let value = 0;
  for (let i = 0; i < 5 && at + i < bytes.length; i++) {
    value |= (bytes[at + i]! & 127) << 7 * i;
    if (bytes[at + i]! < 128) return [value, at + i + 1];
  }
}
const string = (value: string) => Buffer.concat([varint(Buffer.byteLength(value)), Buffer.from(value)]);

/**
 * Join a server in offline mode as a player that does nothing, for versions without a pinned Carpet (#1682).
 * It answers no keep-alive, so the server drops it after about 30 seconds.
 */
export async function joinIdlePlayer(port: number, protocol: number, name: string): Promise<Socket> {
  /** Protocol 764 (1.20.2) added the configuration phase between login and play. */
  const configures = protocol >= 764;
  const socket = createConnection(port, "127.0.0.1");
  let received = Buffer.alloc(0), compressed = false, phase: "login" | "configuration" | "play" = "login";
  const joined = () => phase === "play";
  const send = (id: number, ...parts: Buffer[]) => {
    const body = Buffer.concat([...(compressed ? [varint(0)] : []), varint(id), ...parts]);
    socket.write(Buffer.concat([varint(body.length), body]));
  };
  await new Promise<void>((resolve, reject) => {
    const receive = (frame: Buffer) => {
      let packet = frame;
      if (compressed) {
        const [size, at] = readVarint(frame)!;
        packet = size ? inflateSync(frame.subarray(at)) : frame.subarray(at);
      }
      const id = readVarint(packet)![0];
      if (phase === "login") {
        if (id === 0) reject(Error(`login refused: ${packet.toString("utf8")}`));
        else if (id === 3) compressed = true;
        else if (id === 2 && configures) { send(3); phase = "configuration"; }
        else if (id === 2) { phase = "play"; resolve(); }
      } else if (phase === "configuration" && id === 2) { send(2); phase = "play"; resolve(); }
    };
    socket.once("error", reject);
    socket.once("close", () => reject(Error("connection closed")));
    socket.once("connect", () => {
      send(0, varint(protocol), string("127.0.0.1"), Buffer.from([port >> 8, port & 255]), varint(2));
      send(0, string(name), Buffer.alloc(configures ? 16 : 1));
    });
    socket.on("data", (chunk: Buffer) => {
      if (joined()) return;
      received = Buffer.concat([received, chunk]);
      for (let head = readVarint(received); head && received.length >= head[0] + head[1] && !joined(); head = readVarint(received)) {
        const frame = received.subarray(head[1], head[0] + head[1]);
        received = received.subarray(head[0] + head[1]);
        receive(frame);
      }
    });
  });
  socket.on("error", () => {});
  return socket;
}
