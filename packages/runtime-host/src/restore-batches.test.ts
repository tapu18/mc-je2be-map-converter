import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { writeInitPack } from "@je2be/converter";
import type { PlacedEntity } from "@je2be/core/host";
import { chunkCount, restoreBatch, restoreBatches } from "./restore-batches.ts";

const entity = (x: number, z: number, dimension = "overworld"): PlacedEntity => ({
  type: "minecraft:armor_stand", dimension, pos: {x, y: 64, z}, rot: {x: 0, y: 0},
  tags: [], equipment: [], scores: [], persistent: true,
});

it("keeps checkpoint indices in input order and limits both sides to eight chunks", () => {
  expect([...restoreBatches([
    entity(-113, -128), entity(-113, -1), entity(-1, -1), entity(-1, -1),
    entity(0, -1), entity(0, 128), entity(0, 128, "the_end"),
  ])]).toEqual([
    {start: 0, end: 4, dimension: "overworld", min: {x: -8, z: -8}, max: {x: -1, z: -1}},
    {start: 4, end: 5, dimension: "overworld", min: {x: 0, z: -1}, max: {x: 0, z: -1}},
    {start: 5, end: 6, dimension: "overworld", min: {x: 0, z: 8}, max: {x: 0, z: 8}},
    {start: 6, end: 7, dimension: "the_end", min: {x: 0, z: 8}, max: {x: 0, z: 8}},
  ]);
  expect([...restoreBatches([])]).toEqual([]);
});

it("cuts a batch into consecutive rectangles within a smaller chunk limit", () => {
  const entities = Array.from({length: 64}, (_, i) => entity(16 * (i >> 3), 16 * (i % 8)));
  const parts = [];
  for (let start = 0; start < 64; start = parts.at(-1)!.end) parts.push(restoreBatch(entities, start, 64, 44));
  expect(parts.map(part => [part.start, part.end, chunkCount(part)])).toEqual([[0, 40, 40], [40, 64, 24]]);
  expect(restoreBatch(entities, 5, 64, 1)).toMatchObject({start: 5, end: 6});
});

it("converter が書く順では、(cx, cz) の辞書順より矩形が少ない（#853）", () => {
  // 24×24 チャンクの全チャンクに1体ずつ（負の座標をまたぐ）。次元は混ぜて渡す。
  const entities = ["the_end", "overworld"].flatMap(dimension => Array.from({length: 24 * 24}, (_, i) =>
    entity(16 * (i % 24 - 8), 16 * (Math.floor(i / 24) - 8), dimension)));
  const dir = mkdtempSync(join(tmpdir(), "je2be-restore-order-"));
  try {
    writeInitPack(dir, [], entities);
    const data = readFileSync(join(dir, "behavior_packs/je2be_init/scripts/data.js"), "utf8");
    const written = JSON.parse(/^export const entities = (.*);$/m.exec(data)![1]!) as PlacedEntity[];
    const key = (e: PlacedEntity) => JSON.stringify([e.dimension, e.pos]);
    expect(written.map(key).sort()).toEqual(entities.map(key).sort());
    const lexicographic = [...entities].sort((a, b) =>
      a.dimension.localeCompare(b.dimension) || a.pos.x - b.pos.x || a.pos.z - b.pos.z);
    expect([...restoreBatches(lexicographic)]).toHaveLength(2 * 24 * 3);
    expect([...restoreBatches(written)]).toHaveLength(2 * 3 * 3);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
