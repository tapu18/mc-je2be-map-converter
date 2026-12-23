// Edits block entities in the LevelDB that Chunker wrote (#952). Chunker 1.21.0 leaves SST files with raw zlib blocks and an empty
// write-ahead log, so the changed records go into a new log, which Bedrock replays when it opens the world.
// Formats: https://github.com/google/leveldb/blob/main/doc/log_format.md, table_format.md and db/version_edit.cc
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";
import { child, readNbtSequence, writeNbt, type NbtCompound } from "@je2be/core";
import { NBT_MAX_BYTES } from "./java-world.ts";

const LOG_BLOCK = 32768;
const BLOCK_ENTITIES = 0x31;
const dimensionIds = new Map([["minecraft:overworld", 0], ["minecraft:the_nether", 1], ["minecraft:the_end", 2]]);

export interface BlockEntityEdit {
  dimension: string;
  pos: [number, number, number];
  /** Bedrock block entity ID. Another block at the position is left alone. Any block entity fits without it. */
  id?: string;
  /** Returns false to leave the block entity alone. */
  apply: (blockEntity: NbtCompound) => boolean | void;
}

interface Stored { seq: bigint; value: Buffer | undefined }

class Reader {
  pos = 0;
  readonly bytes: Buffer;
  constructor(bytes: Buffer) { this.bytes = bytes; }
  get done(): boolean { return this.pos >= this.bytes.length; }
  byte(): number {
    const value = this.bytes[this.pos++];
    if (value === undefined) throw new Error("truncated LevelDB data");
    return value;
  }
  varint(): number {
    let value = 0;
    for (let scale = 1; ; scale *= 128) {
      const byte = this.byte();
      value += (byte & 127) * scale;
      if (!Number.isSafeInteger(value)) throw new Error("invalid LevelDB varint");
      if (byte < 128) return value;
    }
  }
  take(size: number): Buffer {
    if (this.pos + size > this.bytes.length) throw new Error("truncated LevelDB data");
    return this.bytes.subarray(this.pos, this.pos += size);
  }
  slice(): Buffer { return this.take(this.varint()); }
}

const crcTable = Uint32Array.from({length: 256}, (_, n) => {
  let crc = n;
  for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? crc >>> 1 ^ 0x82f63b78 : crc >>> 1;
  return crc;
});
/** CRC-32C as LevelDB stores it. */
function maskedCrc(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255]! ^ crc >>> 8;
  crc = ~crc >>> 0;
  return ((crc >>> 15 | crc << 17) >>> 0) + 0xa282ead8 >>> 0;
}

function* logRecords(bytes: Buffer): Generator<Buffer> {
  let parts: Buffer[] = [];
  for (let block = 0; block < bytes.length; block += LOG_BLOCK) {
    const end = Math.min(block + LOG_BLOCK, bytes.length);
    for (let pos = block; pos + 7 <= end;) {
      const size = bytes.readUInt16LE(pos + 4), type = bytes[pos + 6]!;
      if (type === 0 && size === 0) break;
      if (type > 4 || pos + 7 + size > end) throw new Error("invalid LevelDB log record");
      parts.push(bytes.subarray(pos + 7, pos += 7 + size));
      if (type === 1 || type === 4) { yield Buffer.concat(parts); parts = []; }
    }
  }
  if (parts.length) throw new Error("truncated LevelDB log");
}

/** One record in the format that the write-ahead log and the manifest share, from the start of a file. */
export function encodeLog(record: Buffer): Buffer {
  const out: Buffer[] = [];
  for (let pos = 0, first = true; first || pos < record.length; first = false) {
    // Every record but the last fills its block, so each one starts at a block boundary.
    const data = record.subarray(pos, pos + LOG_BLOCK - 7);
    pos += data.length;
    const body = Buffer.concat([Buffer.of(first ? pos >= record.length ? 1 : 2 : pos >= record.length ? 4 : 3), data]);
    const header = Buffer.alloc(6);
    header.writeUInt32LE(maskedCrc(body));
    header.writeUInt16LE(data.length, 4);
    out.push(header, body);
  }
  return Buffer.concat(out);
}

/** Live tables and the last sequence number, from the current manifest. */
function readManifest(db: string): {tables: {number: number; smallest: Buffer; largest: Buffer}[]; lastSequence: bigint; logNumber: number} {
  const tables = new Map<number, {number: number; smallest: Buffer; largest: Buffer}>();
  let lastSequence = 0n, logNumber = 0;
  for (const record of logRecords(readFileSync(join(db, readFileSync(join(db, "CURRENT"), "utf8").trim())))) {
    const edit = new Reader(record);
    while (!edit.done) {
      const tag = edit.varint();
      if (tag === 1) edit.slice();
      else if (tag === 2) logNumber = edit.varint();
      else if (tag === 3 || tag === 9) edit.varint();
      else if (tag === 4) lastSequence = BigInt(edit.varint());
      else if (tag === 5) { edit.varint(); edit.slice(); }
      else if (tag === 6) { edit.varint(); tables.delete(edit.varint()); }
      else if (tag === 7) {
        edit.varint();
        const number = edit.varint();
        edit.varint();
        tables.set(number, {number, smallest: edit.slice(), largest: edit.slice()});
      } else throw new Error(`unknown LevelDB manifest tag ${tag}`);
    }
  }
  return {tables: [...tables.values()], lastSequence, logNumber};
}

const userKey = (internal: Buffer): Buffer => internal.subarray(0, -8);

function* tableBlock(file: Buffer, handle: Reader): Generator<[key: Buffer, value: Buffer]> {
  const offset = handle.varint(), size = handle.varint(), stored = file.subarray(offset, offset + size);
  const type = file[offset + size], limit = {maxOutputLength: NBT_MAX_BYTES};
  const data = type === 0 ? stored : type === 2 ? inflateSync(stored, limit) : type === 4 ? inflateRawSync(stored, limit) : undefined;
  if (!data) throw new Error(`unsupported LevelDB compression ${type}`);
  const entries = new Reader(data.subarray(0, data.length - 4 - 4 * data.readUInt32LE(data.length - 4)));
  let key: Buffer = Buffer.alloc(0);
  while (!entries.done) {
    const shared = entries.varint(), rest = entries.varint(), length = entries.varint();
    key = Buffer.concat([key.subarray(0, shared), entries.take(rest)]);
    yield [key, entries.take(length)];
  }
}

/** The newest stored values of the keys (hex). */
function readValues(db: string, keys: ReadonlyMap<string, Buffer>, {tables, logNumber}: ReturnType<typeof readManifest>): Map<string, Stored> {
  const found = new Map<string, Stored>();
  const keep = (key: string, seq: bigint, value: Buffer | undefined) => {
    const known = found.get(key);
    if (!known || seq > known.seq) found.set(key, {seq, value});
  };
  for (const {number, smallest, largest} of tables) {
    const wanted = [...keys].filter(([, key]) => key.compare(userKey(smallest)) >= 0 && key.compare(userKey(largest)) <= 0).sort(([, a], [, b]) => a.compare(b));
    if (!wanted.length) continue;
    const name = String(number).padStart(6, "0"), file = readFileSync([".ldb", ".sst"].map(suffix => join(db, name + suffix)).find(existsSync) ?? join(db, `${name}.ldb`));
    const footer = new Reader(file.subarray(-48));
    footer.varint(); footer.varint();
    // Both lists are sorted: an index entry holds a key not below the last one of its block.
    let next = 0;
    for (const [last, handle] of tableBlock(file, footer)) {
      const from = next;
      while (next < wanted.length && wanted[next]![1].compare(userKey(last)) <= 0) next++;
      if (next === from) continue;
      const here = new Set(wanted.slice(from, next).map(([key]) => key));
      for (const [internal, value] of tableBlock(file, new Reader(handle))) {
        const key = userKey(internal).toString("hex");
        if (!here.has(key)) continue;
        const trailer = internal.readBigUInt64LE(internal.length - 8);
        keep(key, trailer >> 8n, trailer & 255n ? value : undefined);
      }
      if (next === wanted.length) break;
    }
  }
  for (const name of readdirSync(db)) {
    if (!/^\d+\.log$/.test(name) || parseInt(name, 10) < logNumber) continue;
    for (const record of logRecords(readFileSync(join(db, name)))) {
      const sequence = record.readBigUInt64LE(0), count = record.readUInt32LE(8), batch = new Reader(record.subarray(12));
      for (let i = 0; i < count; i++) {
        const put = batch.byte() === 1, key = batch.slice().toString("hex"), value = put ? batch.slice() : undefined;
        if (keys.has(key)) keep(key, sequence + BigInt(i), value);
      }
    }
  }
  return found;
}

function chunkKey({dimension, pos: [x, , z]}: BlockEntityEdit): Buffer {
  const id = dimensionIds.get(dimension);
  if (id === undefined) throw new Error(`no Bedrock dimension for ${dimension}`);
  const key = Buffer.alloc(id ? 13 : 9, BLOCK_ENTITIES);
  key.writeInt32LE(x >> 4, 0);
  key.writeInt32LE(z >> 4, 4);
  if (id) key.writeInt32LE(id, 8);
  return key;
}

const varint = (value: number): Buffer => {
  const out: number[] = [];
  for (; value > 127; value = Math.floor(value / 128)) out.push(value & 127 | 128);
  return Buffer.from([...out, value]);
};

/** Write records after every file that exists, so that Bedrock replays them last. */
function writeRecords(db: string, sequence: bigint, puts: Buffer[]): void {
  // An earlier edit may have written records of other keys.
  for (const name of readdirSync(db)) {
    if (!/^\d+\.log$/.test(name)) continue;
    for (const record of logRecords(readFileSync(join(db, name)))) {
      const last = record.readBigUInt64LE(0) + BigInt(record.readUInt32LE(8)) - 1n;
      if (last > sequence) sequence = last;
    }
  }
  const header = Buffer.alloc(12);
  header.writeBigUInt64LE(sequence + 1n);
  header.writeUInt32LE(puts.length, 8);
  const number = Math.max(...readdirSync(db).map(name => Number(/\d+/.exec(name)?.[0] ?? 0))) + 1;
  writeFileSync(join(db, `${String(number).padStart(6, "0")}.log`), encodeLog(Buffer.concat([header, ...puts])), {flag: "wx"});
}
const putRecord = (key: Buffer, value: Buffer): Buffer => Buffer.concat([Buffer.of(1), varint(key.length), key, varint(value.length), value]);

/** Change block entities of a converted world that no server has open. Returns the edits whose block entity is not there. */
export function editBlockEntities<T extends BlockEntityEdit>(db: string, edits: readonly T[]): T[] {
  if (!edits.length) return [];
  const chunks = new Map<string, {key: Buffer; edits: T[]}>();
  for (const edit of edits) {
    const key = chunkKey(edit), hex = key.toString("hex"), chunk = chunks.get(hex);
    if (chunk) chunk.edits.push(edit); else chunks.set(hex, {key, edits: [edit]});
  }
  const manifest = readManifest(db), missing = new Set<T>(), puts: Buffer[] = [];
  const stored = readValues(db, new Map([...chunks].map(([hex, {key}]) => [hex, key])), manifest);
  let sequence = manifest.lastSequence;
  for (const {seq} of stored.values()) if (seq > sequence) sequence = seq;
  for (const [hex, {key, edits: here}] of chunks) {
    const bytes = stored.get(hex)?.value, roots = bytes ? readNbtSequence(bytes, "bedrock") : [];
    let changed = false;
    for (const edit of here) {
      const root = roots.find(({tag}) => (edit.id === undefined || child(tag, "id")?.value === edit.id) && ["x", "y", "z"].every((axis, i) => child(tag, axis)?.value === edit.pos[i]));
      if (!root || edit.apply(root.tag) === false) missing.add(edit); else changed = true;
    }
    if (!changed) continue;
    const value = Buffer.concat(roots.map(root => writeNbt(root, "bedrock")));
    puts.push(putRecord(key, value));
  }
  const left = edits.filter(edit => missing.has(edit));
  if (puts.length) writeRecords(db, sequence, puts);
  return left;
}

export interface ActorEdit {
  dimension: string;
  /** A block in the chunk that holds the entity */
  pos: [number, number, number];
  /** Whether the stored entity is the one to change. Each entity takes one edit at most. */
  matches: (actor: NbtCompound) => boolean;
  apply: (actor: NbtCompound) => void;
}

/** The chunk's list of entity IDs: "digp", then the chunk and dimension as for block entities. */
function digpKey(edit: ActorEdit): Buffer {
  return Buffer.concat([Buffer.from("digp"), chunkKey(edit).subarray(0, -1)]);
}
const actorKey = (id: Buffer): Buffer => Buffer.concat([Buffer.from("actorprefix"), id]);

/** Change entities of a converted world that no server has open, in the format of BE 1.18.30+. Returns the edits whose entity is not there. */
export function editActors<T extends ActorEdit>(db: string, edits: readonly T[]): T[] {
  if (!edits.length) return [];
  const manifest = readManifest(db);
  const chunks = new Map<string, {key: Buffer; edits: T[]}>();
  for (const edit of edits) {
    const key = digpKey(edit), hex = key.toString("hex"), chunk = chunks.get(hex);
    if (chunk) chunk.edits.push(edit); else chunks.set(hex, {key, edits: [edit]});
  }
  const lists = readValues(db, new Map([...chunks].map(([hex, {key}]) => [hex, key])), manifest);
  const ids = new Map<string, Buffer>();
  for (const {value} of lists.values()) {
    for (let at = 0; value && at + 8 <= value.length; at += 8) {
      const key = actorKey(value.subarray(at, at + 8));
      ids.set(key.toString("hex"), key);
    }
  }
  const actors = readValues(db, ids, manifest);
  let sequence = manifest.lastSequence;
  for (const {seq} of [...lists.values(), ...actors.values()]) if (seq > sequence) sequence = seq;
  const missing = new Set<T>(), puts: Buffer[] = [];
  for (const [hex, {edits: here}] of chunks) {
    const value = lists.get(hex)?.value, stored: {key: Buffer; root: ReturnType<typeof readNbtSequence>[number]}[] = [];
    for (let at = 0; value && at + 8 <= value.length; at += 8) {
      const key = actorKey(value.subarray(at, at + 8)), bytes = actors.get(key.toString("hex"))?.value;
      const root = bytes && readNbtSequence(bytes, "bedrock")[0];
      if (root) stored.push({key, root});
    }
    const taken = new Set<number>();
    for (const edit of here) {
      const index = stored.findIndex(({root}, i) => !taken.has(i) && edit.matches(root.tag));
      if (index < 0) { missing.add(edit); continue; }
      taken.add(index);
      edit.apply(stored[index]!.root.tag);
    }
    for (const i of taken) puts.push(putRecord(stored[i]!.key, Buffer.from(writeNbt(stored[i]!.root, "bedrock"))));
  }
  if (puts.length) writeRecords(db, sequence, puts);
  return edits.filter(edit => missing.has(edit));
}
