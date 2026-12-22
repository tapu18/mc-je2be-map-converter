import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { nbt, writeNbt, type NbtCompound, type NbtTag } from "@je2be/core";
import { collectInitialWorldSettings } from "./initial-world-settings.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function world(files: Record<string, NbtTag>, level: Record<string, NbtTag> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "je2be-world-settings-test-"));
  dirs.push(dir);
  const write = (file: string, tag: NbtCompound) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), gzipSync(writeNbt({ name: "", tag }, "java")));
  };
  write("level.dat", nbt.compound({ Data: nbt.compound(level) }));
  for (const [file, data] of Object.entries(files)) write(file, nbt.compound({ data }));
  return dir;
}
interface Border { size?: number; x?: number; z?: number; target?: number; time?: number }
const saved = ({ size = 59999968, x = 0, z = 0, target = size, time = 0 }: Border = {}) => nbt.compound({
  size: nbt.double(size), center_x: nbt.double(x), center_z: nbt.double(z), lerp_target: nbt.double(target), lerp_time: nbt.long(BigInt(time)),
});
const legacy = ({ size = 59999968, x = 0, z = 0, target = size, time = 0 }: Border = {}) => ({
  BorderSize: nbt.double(size), BorderCenterX: nbt.double(x), BorderCenterZ: nbt.double(z),
  BorderSizeLerpTarget: nbt.double(target), BorderSizeLerpTime: nbt.long(BigInt(time)),
});
const borders = (dir: string) => collectInitialWorldSettings(dir).worldBorders;

describe("保存済みワールドボーダー（#867）", () => {
  const changed = { size: 130, centerX: 0, centerZ: 0, lerpTarget: 130, lerpTime: 0 };

  it("26.x のディメンションごとの world_border.dat を読む", () => {
    expect(borders(world({
      "dimensions/minecraft/overworld/data/minecraft/world_border.dat": saved(),
      "dimensions/minecraft/the_nether/data/minecraft/world_border.dat": saved({ size: 130 }),
      "dimensions/demo/rooms/a/data/minecraft/world_border.dat": saved({ size: 130 }),
    }))).toEqual([
      { dimension: "demo:rooms/a", source: "dimensions/demo/rooms/a/data/minecraft/world_border.dat", ...changed },
      { dimension: "minecraft:the_nether", source: "dimensions/minecraft/the_nether/data/minecraft/world_border.dat", ...changed },
    ]);
  });

  it("1.21.9〜1.21.11 の data/world_border.dat を読む", () => {
    expect(borders(world({
      "data/world_border.dat": saved({ size: 130 }),
      "DIM-1/data/world_border.dat": saved({ size: 130 }),
      "DIM1/data/world_border.dat": saved(),
      "dimensions/demo/room/data/world_border.dat": saved({ size: 130 }),
    })).map(border => [border.dimension, border.source])).toEqual([
      ["demo:room", "dimensions/demo/room/data/world_border.dat"],
      ["minecraft:overworld", "data/world_border.dat"],
      ["minecraft:the_nether", "DIM-1/data/world_border.dat"],
    ]);
  });

  it("1.21.8 以前の level.dat を読む", () => {
    expect(borders(world({}, legacy({ size: 130 })))).toEqual([{ source: "level.dat Data.BorderSize", ...changed }]);
  });

  it.each<[string, Border, boolean]>([
    ["既定の直径", {}, false],
    ["26.x の一部の既定の直径", { size: 60000000 }, false],
    ["変化が終わった状態", { time: 0, target: 100 }, false],
    ["既定の直径で、移動先が同じ", { time: 1000 }, false],
    ["狭い直径", { size: 10000 }, true],
    ["中心 X の移動", { x: 12.5 }, true],
    ["中心 Z の移動", { z: -33.5 }, true],
    ["収縮の途中", { target: 500, time: 1000 }, true],
  ])("%s: どの形式でも判定が同じ", (_name, border, reported) => {
    for (const dir of [
      world({ "dimensions/minecraft/overworld/data/minecraft/world_border.dat": saved(border) }),
      world({ "data/world_border.dat": saved(border) }),
      world({}, legacy(border)),
    ]) expect(borders(dir)).toHaveLength(reported ? 1 : 0);
  });

  it("保存値がなければ報告しない", () => expect(borders(world({}))).toEqual([]));
});
