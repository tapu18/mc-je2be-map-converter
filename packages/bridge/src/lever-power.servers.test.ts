// BE のレバーは lever_direction によらず open_bit で電源を出す（#691）。
// 固定版の Geyser 表は床・天井の東向き・南向きで open_bit を反転するため、open_bit を Java の powered に合わせる。
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { MappingTables } from "@je2be/core";
import { loadRewriteContext } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { waitBedrockTicks } from "./poc-kit.ts";
import { rewriteResources } from "./rewrite-resources.ts";

// レバーは置いた方向の隣にあるランプを動かす。ランプから見たレバーの位置
const offsets: Record<string, [number, number, number]> = {
  up_north_south: [0, 1, 0], up_east_west: [0, 1, 0], down_north_south: [0, -1, 0], down_east_west: [0, -1, 0],
  north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0],
};

let bds: BedrockServer;
let tables: MappingTables;
let mappings: ReturnType<typeof loadRewriteContext>["mappings"];
beforeAll(async () => {
  const resources = await rewriteResources();
  tables = JSON.parse(readFileSync(resources.mappingsJson, "utf8")) as MappingTables;
  mappings = loadRewriteContext(resources, "snbt").mappings;
  bds = await BedrockServer.start();
}, 600_000);
afterAll(async () => { await bds?.stop(); });

async function run(command: string): Promise<void> {
  const result = await bds.exec(command);
  if (!result.ok || result.result?.successCount !== 1) throw new Error(`${command}: ${JSON.stringify(result)}`);
}

it("powers a lamp exactly when open_bit is set, and reads Java powered from open_bit", async () => {
  const levers = tables.blocks.filter(row => row.java.id === "minecraft:lever");
  // 表が open_bit を反転する行があること（この反転が #691 の原因）
  expect(levers.some(row => String(row.bedrock.states.open_bit) !== row.java.states.powered)).toBe(true);
  const directions = [...new Set(levers.map(row => String(row.bedrock.states.lever_direction)))].sort();
  expect(directions).toEqual(Object.keys(offsets).sort());

  const lit: Record<string, boolean> = {};
  for (const [i, direction] of directions.entries()) {
    for (const [j, open] of [true, false].entries()) {
      const lamp = [8 + i * 4, -50, 8 + j * 4];
      const lever = lamp.map((v, axis) => v + offsets[direction]![axis]!);
      await run(`setblock ${lamp.join(" ")} redstone_lamp`);
      await run(`setblock ${lever.join(" ")} lever ["lever_direction"="${direction}","open_bit"=${open}]`);
      const placed = await bds.request<{ type: string; states: Record<string, unknown> }[]>("blocks", { from: lever, to: lever });
      expect(placed.result?.[0]).toMatchObject({ type: "minecraft:lever", states: { lever_direction: direction, open_bit: open } });
    }
  }
  await waitBedrockTicks(bds, 4);
  for (const [i, direction] of directions.entries()) {
    for (const [j, open] of [true, false].entries()) {
      const lamp = [8 + i * 4, -50, 8 + j * 4];
      const read = await bds.request<{ type: string }[]>("blocks", { from: lamp, to: lamp });
      lit[`${direction} open_bit=${open}`] = read.result?.[0]?.type === "minecraft:lit_redstone_lamp";
    }
  }
  console.log(`BE lever lamps: ${JSON.stringify(lit)}`);
  expect(lit).toEqual(Object.fromEntries(Object.keys(lit).map(key => [key, key.endsWith("open_bit=true")])));

  for (const [states, , java] of mappings.blockReadMappings()["minecraft:lever"]!) expect(java.powered).toBe(String(states.open_bit));
  for (const powered of ["true", "false"]) {
    expect(mappings.blockPredicate("minecraft:lever", { powered })).toMatchObject({ status: "mapped", target: { states: { open_bit: powered === "true" } } });
  }
});
