import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nbt, nbtToPlain, writeNbt, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { editBlockEntities, encodeLog, type BlockEntityEdit } from "./bedrock-db.ts";

const pot = (x: number, z: number, text = "") => writeNbt({name: "", tag: nbt.compound({id: nbt.string("DecoratedPot"), x: nbt.int(x), y: nbt.int(5), z: nbt.int(z), text: nbt.string(text)})}, "bedrock");
const key = (...ints: number[]) => { const out = Buffer.alloc(ints.length * 4 + 1, 0x31); ints.forEach((value, i) => out.writeInt32LE(value, i * 4)); return out; };
const varint = (value: number): Buffer => value < 128 ? Buffer.of(value) : Buffer.concat([Buffer.of(value & 127 | 128), varint(value >> 7)]);
const slice = (bytes: Uint8Array) => Buffer.concat([varint(bytes.length), bytes]);

// Chunker's own tables are read in poc/terrain-converter/saved-blocks.servers.test.ts; here every record is in the log.
it("edits block entities in every dimension and keeps their neighbours (#952)", () => {
  const db = mkdtempSync(join(tmpdir(), "je2be-db-"));
  try {
    writeFileSync(join(db, "CURRENT"), "MANIFEST-000002\n");
    writeFileSync(join(db, "MANIFEST-000002"), encodeLog(Buffer.of(2, 3, 4, 9))); // log 3, last sequence 9
    const records: [Buffer, Uint8Array][] = [
      // Longer than one 32 KiB log block, before and after the edit.
      [key(-1, 0), Buffer.concat([pot(-3, 2), pot(-4, 2, "long ".repeat(10000))])],
      [key(0, 0, 1), pot(1, 1)],
    ];
    const header = Buffer.alloc(12);
    header.writeBigUInt64LE(10n);
    header.writeUInt32LE(records.length, 8);
    writeFileSync(join(db, "000003.log"), encodeLog(Buffer.concat([header, ...records.flatMap(([at, value]) => [Buffer.of(1), slice(at), slice(value)])])));

    const edit = (dimension: string, pos: [number, number, number], id = "DecoratedPot"): BlockEntityEdit =>
      ({dimension, pos, id, apply: be => { be.value.set("LootTable", nbt.string("t")); }});
    const absent = [edit("minecraft:overworld", [-3, 6, 2]), edit("minecraft:the_end", [1, 5, 1]), edit("minecraft:the_nether", [1, 5, 1], "Chest")];
    expect(editBlockEntities(db, [edit("minecraft:overworld", [-3, 5, 2]), edit("minecraft:the_nether", [1, 5, 1]), ...absent])).toEqual(absent);
    expect(readdirSync(db).sort()).toEqual(["000003.log", "000004.log", "CURRENT", "MANIFEST-000002"]);

    const seen: Record<string, unknown>[] = [];
    const read = (dimension: string, pos: [number, number, number]) => ({dimension, pos, id: "DecoratedPot", apply: (be: NbtCompound) => { seen.push(nbtToPlain(be) as Record<string, unknown>); return false; }});
    editBlockEntities(db, [read("minecraft:overworld", [-3, 5, 2]), read("minecraft:overworld", [-4, 5, 2]), read("minecraft:the_nether", [1, 5, 1])]);
    expect(seen.map(be => be.LootTable)).toEqual(["t", undefined, "t"]);
    expect(seen[1]!.text).toHaveLength(50000);
    expect(readdirSync(db)).toHaveLength(4);
  } finally { rmSync(db, {recursive: true, force: true}); }
});
