import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, countedWhenMined, MappingLookup, minedBlockTable, minedTools, serializeCommandIR, toCommandIR, unminedBlocks, type CommandTreeNode, type MappingTables } from "@je2be/core";
import { countsWithTool, minedJavaBlock } from "@je2be/core/host";
import { minedBlockNeeds } from "@je2be/converter";
import { paths } from "./paths.ts";

// #1425: which Java block a mined Bedrock block was.
const reverse = new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables).blockReadMappings();
const short = (id: string) => id.replace("minecraft:", "");
const unmined = new Set(unminedBlocks.flatMap(line => line.split(" ")));
const measured = [...minedTools.flatMap(([, lines]) => lines.flatMap(line => line.split(" "))), ...unmined];

it("supports exactly the blocks that Bedrock tells apart", () => {
  const shared = new Set<string>();
  for (const rows of Object.values(reverse)) {
    if (new Set(rows.map(row => row[1])).size === 1) continue;
    // A row without a state matches any value of it, as the stem of a vine does (#1569).
    for (const [states, java] of rows) for (const [other, java2] of rows) {
      if (java === java2 || !Object.entries(states).every(([k, v]) => !Object.hasOwn(other, k) || other[k] === v)) continue;
      shared.add(short(java)).add(short(java2));
    }
  }
  expect(measured.filter(id => !countedWhenMined(id)).sort()).toEqual([...shared].filter(id => !unmined.has(id)).sort());
  // An old name, and the block whose count is random in Java.
  expect(["grass", "dragon_egg"].map(countedWhenMined)).toEqual([false, false]);
});

it("finds the Java block of every mapped Bedrock state", () => {
  const table = new Map(minedBlockTable(reverse, "all"));
  const found = new Set<string>();
  for (const [id, rows] of Object.entries(reverse)) for (const [states, java] of rows) {
    const expected = countedWhenMined(short(java)) && !unmined.has(short(java)) ? java : undefined;
    expect(minedJavaBlock(table, id, () => states), `${id} ${JSON.stringify(states)}`).toBe(expected);
    if (expected) found.add(short(expected));
  }
  expect(measured.filter(id => countedWhenMined(id) && !found.has(id) && !unmined.has(id))).toEqual([]);
});

it("requires the tool that Java requires", () => {
  expect([undefined, "minecraft:iron_shovel", "minecraft:wooden_pickaxe"].map(item => countsWithTool("minecraft:tuff_bricks", item))).toEqual([false, false, true]);
  expect(countsWithTool("minecraft:iron_ore", "minecraft:golden_pickaxe")).toBe(false);
  expect(countsWithTool("minecraft:oak_log", undefined)).toBe(true);
  expect(countsWithTool("minecraft:bedrock", "minecraft:netherite_pickaxe")).toBe(false);
});

it("writes only the blocks that the world's criteria name", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const packOf = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    return {packs: [{functions: {"demo:f": [serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(line, parsed.nodes)})]}}]};
  };
  const needs = minedBlockNeeds([undefined, "dummy", "minecraft.mined:minecraft.bricks", "minecraft.mined:minecraft.red_bed"],
    [packOf("execute as @a run scoreboard objectives add a mined:tuff_bricks"), packOf("scoreboard objectives add b health")]);
  expect(needs).toEqual(new Set(["minecraft:bricks", "minecraft:tuff_bricks"]));
  expect(minedBlockTable(reverse, needs).sort()).toEqual([["minecraft:brick_block", [["minecraft:bricks"]]], ["minecraft:tuff_bricks", [["minecraft:tuff_bricks"]]]]);
  expect(minedBlockNeeds(["dummy"], [packOf("say objectives")])).toEqual(new Set());
});
