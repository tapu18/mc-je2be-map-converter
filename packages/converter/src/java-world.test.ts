import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nbt, nbtToPlain, writeNbt, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { JavaWorld } from "./java-world.ts";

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
