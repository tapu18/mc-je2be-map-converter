import { rmSync } from "node:fs";
import { expect, it } from "vitest";
import { INIT_LOG_MARK } from "@je2be/converter";
import { BedrockServer } from "../../bridge/src/bedrock.ts";
import { buildConvertedWorld } from "../../bridge/src/scenario/run.ts";

it("keeps tagged functions with unsupported macros and starts load, tick and command block chains (#1057)", async () => {
  const converted = await buildConvertedWorld({
    id: "runtime/unsupported-macro-tag", description: "", setup: ["scoreboard objectives add t dummy"], play: [], observe: {},
    actions: [{ commandBlocks: [{ pos: [2, -60, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function demo:chain" }] }],
    datapack: {
      functions: {
        "demo:load": ["scoreboard players add #load t 1"],
        "demo:tick": ["scoreboard players add #tick t 1"],
        "demo:chain": ["scoreboard players add #chain t 1"],
        "demo:macro": ["$scoreboard players $(op) #skipped t 1", "scoreboard players set #retained t 1"],
      },
      functionTags: {
        "minecraft:load": { values: ["demo:load", "demo:macro"] },
        "minecraft:tick": { values: ["demo:macro", "demo:tick"] },
      },
    },
  }, []);
  try {
    expect(converted.report.datapacks.diagnostics).toEqual([
      expect.objectContaining({ path: "data/demo/function/macro.mcfunction:1", reason: expect.stringContaining("macro") }),
    ]);
    expect(converted.report.commands?.chains).toEqual([expect.objectContaining({ status: "runtime" })]);
    const bds = await BedrockServer.start({ world: converted.world, worldSettings: "preserve", tickingArea: false });
    try {
      const scores = async () => {
        const response = await bds.request<{ objective: string; scores: { participant: string; score: number }[] }[]>("scores");
        return Object.fromEntries(response.result?.find(o => o.objective === "t")?.scores.map(s => [s.participant, s.score]) ?? []);
      };
      await bds.waitForLog(l => l.includes(INIT_LOG_MARK), 10_000, "generated init pack");
      await expect.poll(async () => (await scores())["#tick"] ?? 0, { timeout: 30_000 }).toBeGreaterThan(0);
      expect(await scores()).toMatchObject({ "#load": 1, "#retained": 1 });
      expect(bds.log.some(l => l.includes("UNSUPPORTED function demo:macro line 1"))).toBe(true);
      expect(bds.log.some(l => l.includes("initialization failed"))).toBe(false);
      expect((await bds.exec("tickingarea add circle 2 -60 2 1 macro_tag")).ok).toBe(true);
      await expect.poll(async () => (await bds.request("loaded", { pos: [2, -60, 2] })).result).toBe(true);
      expect((await bds.exec("setblock 2 -60 1 redstone_block")).ok).toBe(true);
      await expect.poll(scores, { timeout: 10_000 }).toMatchObject({ "#chain": 1 });
      expect((await scores())["#skipped"]).toBeUndefined();
    } finally { await bds.stop(); }
  } finally { rmSync(converted.work, { recursive: true, force: true }); }
});
