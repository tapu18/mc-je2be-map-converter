import { crc32, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
/** Largest side of a texture that is copied into the output. */
export const PNG_MAX_SIDE = 4096;

/** The size of a PNG after checking its chunks and the amount of pixel data. Throws on a broken or too large image. */
export function checkPng(data: Buffer): { width: number; height: number } {
  if (data.length < 8 || !data.subarray(0, 8).equals(SIGNATURE)) throw new Error("PNG ではない");
  let size: { width: number; height: number } | undefined, bits = 0, interlaced = false, palette = false, needsPalette = false, ended = false;
  const parts: Buffer[] = [];
  for (let at = 8; at < data.length && !ended;) {
    const length = at + 12 <= data.length ? data.readUInt32BE(at) : Infinity;
    if (at + 12 + length > data.length) throw new Error("PNG が途中で切れている");
    const type = data.toString("latin1", at + 4, at + 8), body = data.subarray(at + 8, at + 8 + length);
    if (crc32(data.subarray(at + 4, at + 8 + length)) !== data.readUInt32BE(at + 8 + length)) throw new Error("PNG の CRC が合わない");
    if (!size) {
      if (type !== "IHDR" || length !== 13) throw new Error("PNG の IHDR が不正");
      const width = body.readUInt32BE(0), height = body.readUInt32BE(4), depth = body[8]!, color = body[9]!;
      if (!width || !height || !DEPTHS[color]?.includes(depth) || body[10] || body[11] || body[12]! > 1) throw new Error("PNG の IHDR が不正");
      if (width > PNG_MAX_SIDE || height > PNG_MAX_SIDE) throw new Error(`大きすぎる（${width}×${height}、上限は一辺 ${PNG_MAX_SIDE}）`);
      size = { width, height };
      bits = CHANNELS[color]! * depth;
      needsPalette = color === 3;
      interlaced = body[12] === 1;
    } else if (type === "PLTE") palette = true;
    else if (type === "IDAT") parts.push(body);
    else if (type === "IEND") ended = true;
    at += 12 + length;
  }
  if (!size || !ended || !parts.length || needsPalette && !palette) throw new Error("PNG に必要なチャンクがない");
  const expected = (Math.ceil(size.width * bits / 8) + 1) * size.height;
  let pixels: Buffer;
  // Interlaced images have up to seven passes, whose extra row bytes stay below this bound.
  try { pixels = inflateSync(Buffer.concat(parts), { maxOutputLength: expected * 2 + 1024 }); } catch { throw new Error("PNG の画素を展開できない"); }
  if (!interlaced && pixels.length < expected) throw new Error("PNG の画素が足りない");
  return size;
}
