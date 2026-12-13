import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync, gzipSync } from "node:zlib";
import { nbt, nbtToPlain, writeNbt, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { decompress, JavaWorld, NBT_MAX_BYTES, readGzipNbt } from "./java-world.ts";

function writeRegion(folder: string, tag: NbtCompound): void {
  mkdirSync(folder, { recursive: true });
  const payload = writeNbt({ name: "", tag }, "java");
  const region = Buffer.alloc(3 * 4096);
  region.writeUInt32BE(2 * 256 + 1, 0);
  region.writeUInt32BE(payload.length + 1, 8192);
  region[8196] = 3; // uncompressed NBT
  region.set(payload, 8197);
  writeFileSync(join(folder, "r.0.0.mca"), region);
}

it.each([
  { folder: "entities", dimensionDir: ["dimensions", "minecraft", "the_nether"], legacy: false },
  { folder: "region", dimensionDir: ["DIM-1"], legacy: true },
] as const)("filters $folder chunks in a vanilla dimension without altering other chunk data", ({ folder, dimensionDir, legacy }) => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-entity-filter-"));
  try {
    writeFileSync(join(dir, "level.dat"), "");
    const passenger = nbt.compound({ id: nbt.string("minecraft:painting") });
    const entities = nbt.list("compound", [
      nbt.compound({ id: nbt.string("minecraft:armor_stand"), Passengers: nbt.list("compound", [passenger]) }),
      nbt.compound({ id: nbt.string("minecraft:item_frame"), ItemRotation: nbt.byte(3), Passengers: nbt.list("compound", [passenger]) }),
      nbt.compound({ id: nbt.string("minecraft:glow_item_frame") }),
      nbt.compound({ id: nbt.string("minecraft:painting") }),
      nbt.compound({ id: nbt.string("minecraft:item") }),
    ]);
    const contents = nbt.compound({ xPos: nbt.int(0), zPos: nbt.int(0), Entities: entities });
    writeRegion(join(dir, ...dimensionDir, folder), legacy ? nbt.compound({ Level: contents }) : contents);

    const world = new JavaWorld(dir);
    const dimension = "minecraft:the_nether";
    expect(world.chunk(dimension, 0, 0, folder)).toBeDefined();
    world.removeEntitiesFromChunkerCopy(legacy);
    const filtered = world.chunk(dimension, 0, 0, folder);
    const expected = {
      xPos: 0, zPos: 0, Entities: [
        { id: "minecraft:item_frame", ItemRotation: 3 },
        { id: "minecraft:glow_item_frame" },
        { id: "minecraft:painting" },
      ],
    };
    expect(filtered && nbtToPlain(filtered)).toEqual(legacy ? { Level: expected } : expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const ticket = (type: string, x: number, z: number) => nbt.compound({
  type: nbt.string(type), chunk_pos: {type: "intArray", value: Int32Array.of(x, z)}, level: nbt.int(31),
});
const tickets = nbt.compound({tickets: nbt.list("compound", [
  ticket("minecraft:forced", -256, 42),
  ticket("minecraft:forced", -256, 42),
  ticket("minecraft:forced", 7, -13),
  ticket("minecraft:portal", 1, 2),
])});
const packed = (x: number, z: number) => (BigInt(z) << 32n) | BigInt.asUintN(32, BigInt(x));
const forced = nbt.compound({Forced: {type: "longArray", value: BigInt64Array.of(packed(-256, 42), packed(7, -13))}});

it.each([
  ["26.3", "dimensions/minecraft/overworld/data/minecraft/chunk_tickets.dat", tickets, "minecraft:overworld"],
  ["26.3 nested custom dimension", "dimensions/fixture/path/nested/data/minecraft/chunk_tickets.dat", tickets, "fixture:path/nested"],
  ["1.21.11", "data/chunks.dat", tickets, "minecraft:overworld"],
  ["1.21.11 legacy Nether path", "DIM-1/data/chunks.dat", tickets, "minecraft:the_nether"],
  ["1.21.11 custom dimension", "dimensions/fixture/path/data/chunks.dat", tickets, "fixture:path"],
  ["1.20.4", "DIM1/data/chunks.dat", forced, "minecraft:the_end"],
] as const)("reads saved forced chunks from %s", (_version, file, data, dimension) => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-forced-chunks-"));
  try {
    writeFileSync(join(dir, "level.dat"), "");
    const path = join(dir, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, gzipSync(writeNbt({name: "", tag: nbt.compound({data})}, "java")));
    expect(new JavaWorld(dir).forcedChunks()).toEqual(new Map([
      [dimension, [{x: -256, z: 42}, {x: 7, z: -13}]],
    ]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("lists dimensions Bedrock does not have, with their region file counts (#656)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-custom-dimensions-"));
  try {
    writeFileSync(join(dir, "level.dat"), "");
    for (const file of [
      "region/r.0.0.mca", "DIM-1/region/r.0.0.mca", "dimensions/minecraft/overworld/region/r.0.0.mca",
      "dimensions/fixture/room/region/r.0.0.mca", "dimensions/fixture/room/region/r.-1.0.mca", "dimensions/fixture/room/region/note.txt",
      "dimensions/fixture/room/entities/r.0.0.mca", "dimensions/fixture/path/nested/region/r.0.0.mca", "dimensions/fixture/data_only/data/x.dat",
    ]) {
      mkdirSync(dirname(join(dir, file)), {recursive: true});
      writeFileSync(join(dir, file), "");
    }
    expect(new JavaWorld(dir).customDimensions()).toEqual([
      {dimension: "fixture:path/nested", regionFiles: 1, entityFiles: 0},
      {dimension: "fixture:room", regionFiles: 2, entityFiles: 1},
    ]);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

it("lists bundled resource packs and generated structures in the old and 26.x locations (#669)", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-world-files-"));
  try {
    const put = (file: string, text = "") => { mkdirSync(dirname(join(dir, file)), {recursive: true}); writeFileSync(join(dir, file), text); };
    put("level.dat");
    // 名前が同じだけのもの、構造物でないもの、データパックの中（DP_OMITTED で報告済み）は数えない。
    mkdirSync(join(dir, "resources.zip"));
    for (const file of ["resourcepacks/other.zip", "generated/demo/structures/note.txt", "generated/demo/other/a.nbt", "datapacks/p/data/demo/structure/a.nbt"]) put(file);
    mkdirSync(join(dir, "generated/demo/structures/folder.nbt"));
    expect(new JavaWorld(dir).resourcePacks()).toEqual([]);
    expect(new JavaWorld(dir).generatedStructures()).toEqual([]);

    rmSync(join(dir, "resources.zip"), {recursive: true});
    put("resources.zip", "abc");
    put("resourcepacks/resources.zip", "abcd");
    for (const file of ["demo/structures/room.nbt", "demo/structures/nested/hall.nbt", "minecraft/structure/gate.nbt"]) put(`generated/${file}`);
    expect(new JavaWorld(dir).resourcePacks()).toEqual([{file: "resources.zip", bytes: 3}, {file: "resourcepacks/resources.zip", bytes: 4}]);
    expect(new JavaWorld(dir).generatedStructures()).toEqual([
      {namespace: "demo", directory: "generated/demo/structures", files: ["nested/hall.nbt", "room.nbt"]},
      {namespace: "minecraft", directory: "generated/minecraft/structure", files: ["gate.nbt"]},
    ]);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

it.each([["gzip", gzipSync], ["zlib", deflateSync]] as const)("%s のチャンクは展開後サイズの上限ちょうどまで読み、超えたら拒否する（#837）", (kind, compress) => {
  const data = compress(Buffer.alloc(1000, 7));
  expect(decompress(kind, data, 1000)).toEqual(new Uint8Array(1000).fill(7));
  expect(() => decompress(kind, data, 999)).toThrow(/展開後サイズが上限（999 バイト）/);
  // 壊れたデータは上限超過と区別する。
  expect(() => decompress(kind, Buffer.from("broken"), 1000)).toThrow(expect.objectContaining({ code: "Z_DATA_ERROR" }));
});

it("既定の上限を超えて展開される小さなチャンクと .dat を拒否する（#837）", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-nbt-limit-"));
  try {
    const bomb = gzipSync(Buffer.alloc(NBT_MAX_BYTES + 1));
    expect(bomb.length).toBeLessThan(100_000);
    writeFileSync(join(dir, "level.dat"), bomb);
    expect(() => new JavaWorld(dir).dataVersion()).toThrow(/level\.dat を展開できません.*展開後サイズが上限/);

    const region = Buffer.alloc(8192 + 5 + bomb.length);
    region.writeUInt32BE(2 * 256 + 1, 0);
    region.writeUInt32BE(bomb.length + 1, 8192);
    region[8196] = 1; // gzip
    region.set(bomb, 8197);
    mkdirSync(join(dir, "region"));
    writeFileSync(join(dir, "region", "r.0.0.mca"), region);
    expect(() => new JavaWorld(dir).chunk("minecraft:overworld", 0, 0)).toThrow(/展開後サイズが上限/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("readGzipNbt は展開後とファイル自体のサイズの両方を上限で拒否し、ファイル名を示す（#837）", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-nbt-limit-"));
  try {
    const file = join(dir, "scoreboard.dat");
    const raw = writeNbt({ name: "", tag: nbt.compound({ text: nbt.string("a".repeat(1000)) }) }, "java");
    writeFileSync(file, gzipSync(raw));
    expect(nbtToPlain(readGzipNbt(file, raw.length))).toEqual({ text: "a".repeat(1000) });
    expect(() => readGzipNbt(file, raw.length - 1)).toThrow(/scoreboard\.dat を展開できません.*展開後サイズが上限/);
    expect(() => readGzipNbt(file, 10)).toThrow(/scoreboard\.dat を展開できません.*ファイルサイズが上限/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
