// テスト用の小さな PNG を作る。
import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8), tail = Buffer.alloc(4), name = Buffer.from(type, "latin1");
  head.writeUInt32BE(body.length); name.copy(head, 4);
  tail.writeUInt32BE(crc32(Buffer.concat([name, body])));
  return Buffer.concat([head, body, tail]);
}
export function png(width: number, height: number, fill = 0, pixels = deflateSync(Buffer.alloc((width * 4 + 1) * Math.min(height, 64), fill))): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0))]);
}
