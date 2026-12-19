// #1085: `fill … replace <filter>` whose Java block spreads over several Bedrock IDs, with the real Java grammar.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, MappingLookup, nativeCommandLines, rewriteCommand, rewriteNativeCommand, RuntimeState, type BlockMapping, type CommandTreeNode } from "@je2be/core";
import { compileRuntimeChain, loadBlockDefaults } from "@je2be/converter";
import { paths } from "./paths.ts";

// The check job has no Geyser table; these rows have its shape.
const row = (java: string, states: Record<string, string>, bedrock: string, be: BlockMapping["bedrock"]["states"] = {}): BlockMapping =>
  ({java: {id: `minecraft:${java}`, states}, bedrock: {id: `minecraft:${bedrock}`, states: be}});
const levels = Array.from({length: 16}, (_, level) => level);
const ctx = {
  parser: new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"}),
  blockDefaults: loadBlockDefaults(paths.blocksReport),
  mappings: new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, items: [], blocks: [
    row("stone", {}, "stone"), row("ice", {}, "ice"),
    ...levels.flatMap(level => ["true", "false"].map(waterlogged => row("light", {level: String(level), waterlogged}, `light_block_${level}`))),
    ...["water", "lava"].flatMap(fluid => levels.map(level => row(fluid, {level: String(level)}, level ? `flowing_${fluid}` : fluid, {liquid_depth: level}))),
  ]}),
};
const lines = (source: string) => {
  const result = rewriteNativeCommand(source, ctx);
  if (!("command" in result)) throw Error(JSON.stringify(result));
  return nativeCommandLines(result.command);
};

it("fills once per Bedrock ID, with the placed block's own filter first", () => {
  const light = lines("execute as @a at @s run fill ~ ~ ~ ~1 ~ ~ stone replace light");
  expect(light).toHaveLength(16);
  expect(new Set(light)).toEqual(new Set(levels.map(level => `fill ~ ~ ~ ~1 ~ ~ minecraft:stone replace minecraft:light_block_${level}`)));
  // Blocks placed by an earlier fill must not match a later one.
  expect(lines("fill 0 0 0 1 0 0 light[level=5] replace light")[0]).toBe("fill 0 0 0 1 0 0 minecraft:light_block_5 replace minecraft:light_block_5");
  // Without the audited terrain mapping (#340) the fluids have two IDs.
  for (const fluid of ["water", "lava"]) expect(lines(`fill 0 0 0 1 0 0 ice replace ${fluid}`)).toEqual([fluid, `flowing_${fluid}`].map(id => `fill 0 0 0 1 0 0 minecraft:ice replace minecraft:${id}`));
  expect(lines("fill 0 0 0 1 0 0 ice replace light[level=3]")).toEqual(["fill 0 0 0 1 0 0 minecraft:ice replace minecraft:light_block_3"]);
  // A command block that Bedrock runs itself holds one command, so this rewrite stays unsupported.
  expect(rewriteCommand("fill 0 0 0 1 0 0 stone replace light", ctx)).toMatchObject({status: "unsupported"});
});

it("runs the split fill in a chain, also when a store reads its result", () => {
  for (const fluid of ["water", "lava", "light"]) {
    const fill = `fill 0 0 0 1 0 0 stone replace ${fluid}`;
    for (const command of [fill, `execute store result score a b run ${fill}`]) {
      const result = compileRuntimeChain([{
        dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south", conditional: false, auto: true, trackOutput: false, command,
      }], ctx, "26.3", "snbt", new RuntimeState(), new Map());
      expect(result, command).toMatchObject({skipped: [], unresolved: [], chain: {nativeCommands: [[command, lines(fill).join("\n")]]}});
    }
  }
  // Bedrock's count is wrong for the forms the runtime does not count.
  expect(compileRuntimeChain([{
    dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south", conditional: false, auto: true, trackOutput: false,
    command: "execute store result score a b run fill 0 0 0 1 0 0 stone",
  }], ctx, "26.3", "snbt", new RuntimeState(), new Map())).toHaveProperty("reason");
});
