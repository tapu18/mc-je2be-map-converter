import { rmSync } from "node:fs";
import { INIT_LOG_MARK } from "@je2be/converter";
import { expect, it } from "vitest";
import { BedrockServer } from "./bedrock.ts";
import { buildConvertedWorld } from "./scenario/run.ts";
import type { RawEntity } from "./scenario/normalize.ts";

// #636: Java と BE で ID が違う種類の保存個体を、コマンドと同じ対応表で BE の ID にして再配置する。
it("restores saved entities whose Bedrock IDs differ and reports unsummonable or Java-only types", async () => {
  const placed = (id: string, x: number, extra = "") =>
    `summon minecraft:${id} ${x}.5 -60 8.5 {Tags:["je2be_placed","${id}"],NoAI:1b,PersistenceRequired:1b,Silent:1b${extra}}`;
  const { work, world, report } = await buildConvertedWorld({
    description: "saved entities with Bedrock aliases",
    setup: [
      "gamerule spawn_mobs false",
      "scoreboard objectives add entity_points dummy",
      "fill 2 -60 6 14 -58 10 minecraft:glass outline",
      "fill 3 -59 7 13 -59 9 minecraft:water",
      placed("zombified_piglin", 4),
      placed("evoker", 7),
      placed("tropical_fish", 10),
      placed("illusioner", 12),
      "summon minecraft:falling_block 20.5 -60 8.5 {Tags:[\"je2be_placed\",\"falling_block\"],NoGravity:1b,Time:1,BlockState:{Name:\"minecraft:sand\"}}",
      "scoreboard players set @e[tag=zombified_piglin,limit=1] entity_points 3",
      "scoreboard players set @e[tag=evoker,limit=1] entity_points 5",
    ],
    actions: [],
    observe: {},
  }, []);
  try {
    expect(report.entities.scheduled).toBe(3);
    expect(report.entities.skipped.map((s) => [s.type, s.reason]).sort()).toEqual([
      ["minecraft:falling_block", "BE で召喚できない種類 minecraft:falling_block"],
      ["minecraft:illusioner", "BE に対応する種類がない minecraft:illusioner"],
    ]);
    expect(report.scores.skipped).toEqual([]);
    const bds = await BedrockServer.start({ world, worldSettings: "preserve", tickingArea: false });
    try {
      const line = await bds.waitForLog((l) => l.includes(INIT_LOG_MARK), 30_000, "placed entities initialization");
      expect(line).toContain("3 entity placements, 0 entity errors");
      expect((await bds.exec("tickingarea add 0 -60 0 31 -60 31 placement_observe true")).ok).toBe(true);
      await expect.poll(async () => (await bds.request("loaded", { pos: [8, -60, 8] })).result, { timeout: 10_000 }).toBe(true);
      const result = await bds.request<RawEntity[]>("entities", { query: { tags: ["je2be_placed"] }, scoreObjectives: ["entity_points"] });
      expect(result.ok, result.error).toBe(true);
      const entities = result.result!.map((e) => [e.type, e.tags.filter((t) => t !== "je2be_placed"), e.scores]).sort();
      expect(entities).toEqual([
        ["minecraft:evocation_illager", ["evoker"], { entity_points: 5 }],
        ["minecraft:tropicalfish", ["tropical_fish"], {}],
        ["minecraft:zombie_pigman", ["zombified_piglin"], { entity_points: 3 }],
      ]);
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
