// 土を比べるシナリオの配置に、周りの草ブロックから草が伝播しないことを確かめる（#1623）。
// 通常の速さのランダム tick では偶然通ることがあるので、速さを上げて進める（#518 と同じ形）。
import { describe, expect, it } from "vitest";
import type { JavaBlock } from "../java-dump.ts";
import { loadScenarioDatapack, startScenarioJava } from "./datapack.ts";
import { loadScenarios } from "./load.ts";
import { javaAction, javaTicks } from "./run.ts";

const IDS = ["convert/block-shared-id-chain", "convert/clone-shared-id-chain", "datapack/block-shared-id", "datapack/clone-shared-id"];
const SOIL = new Set(["minecraft:dirt", "minecraft:coarse_dirt", "minecraft:grass_block"]);

describe("dirt fixtures", () => {
  const scenarios = loadScenarios();
  it.each(IDS)("%s: dirt survives random ticks", async (id) => {
    const s = scenarios.find((scenario) => scenario.id === id);
    if (!s) throw new Error(`${id}: シナリオがない`);
    const java = await startScenarioJava(s.datapack);
    try {
      const log: string[] = [];
      await java.exec("tick freeze");
      for (const run of s.setup) await javaAction(java, { run }, log);
      if (s.datapack) await loadScenarioDatapack(java, s.datapack, log);
      // clone で写した先の土も調べるため、シナリオの操作を最後まで進める
      for (const a of [...s.actions, ...(s.play ?? [])]) await javaAction(java, a, log);
      // 平らなワールドの地表（y = -61）より上の、シナリオが置いた土だけを取り出す
      const soil = async (): Promise<JavaBlock[]> =>
        (await java.dump({ blocks: { from: [0, -60, 0], to: [63, -39, 63] } })).blocks!.filter(({ type }) => SOIL.has(type));
      const before = await soil();
      expect(before.map(({ type }) => type)).toEqual(expect.arrayContaining(["minecraft:dirt", "minecraft:coarse_dirt"]));
      expect(before.filter(({ type }) => type === "minecraft:grass_block")).toEqual([]);
      await java.exec("gamerule minecraft:random_tick_speed 4096");
      await javaTicks(java, 20);
      expect(await soil()).toEqual(before);
    } finally {
      await java.stop();
    }
  }, 120_000);
});
