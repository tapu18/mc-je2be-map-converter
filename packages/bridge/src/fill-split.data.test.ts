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

it("fills once per Bedrock ID of a block tag, and names what it cannot select (#1422)", () => {
  const tags: Record<string, string[]> = {ground: ["stone", "ice"], fluid: ["ice", "water"], none: [], old: ["ice", "grass"], gone: ["grass"], slab: ["ice", "red_wool_slab"], double: ["red_wool_slab"]};
  const tagged = {...ctx,
    mappings: new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, items: [], blocks: [
      row("stone", {}, "stone"), row("ice", {}, "ice"), row("water", {level: "0"}, "water"), row("red_wool_slab", {type: "double"}, "red_wool_double_slab")]}),
    blockTags: {members: (id: string) => tags[id.replace("minecraft:", "")]?.map(name => `minecraft:${name}`), absence: () => "定義がない"}};
  const fill = (filter: string) => rewriteNativeCommand(`fill 0 0 0 1 0 0 ice replace ${filter}`, tagged);
  const command = (...ids: string[]) => ids.map(id => `fill 0 0 0 1 0 0 minecraft:ice replace minecraft:${id}`).join("\n");
  // The placed block comes first here too.
  expect(fill("#ground")).toMatchObject({status: "rewritten", command: command("ice", "stone"), issues: []});
  expect(fill("#fluid[level=0]")).toMatchObject({status: "rewritten", command: command("water"), issues: []});
  expect(fill("#old")).toMatchObject({command: command("ice"), issues: [{severity: "warning", message: expect.stringContaining("minecraft:grass")}]});
  expect(fill("#slab")).toMatchObject({command: command("ice"), issues: [{severity: "warning", message: expect.stringContaining("minecraft:red_wool_double_slab")}]});
  for (const [filter, reason] of [["#none", "一致するブロックがなく"], ["#gone", "minecraft:grass"], ["#double", "red_wool_double_slab"], ["#unknown", "定義がない"], ["#ground{a:1}", "NBT"]] as const) {
    expect(fill(filter), filter).toMatchObject({status: "unsupported", issues: [{message: expect.stringContaining(reason)}]});
  }
  expect(rewriteNativeCommand("fill 0 0 0 1 0 0 ice replace #ground", ctx)).toMatchObject({status: "unsupported"});
  // One BE command, as in a command block that Bedrock runs itself, and `clone` hold no tag.
  expect(rewriteCommand("fill 0 0 0 1 0 0 ice replace #ground", tagged)).toMatchObject({status: "unsupported"});
  expect(rewriteNativeCommand("clone 0 0 0 1 0 0 5 0 0 filtered #ground", tagged)).toMatchObject({status: "unsupported"});
});

const chain = (command: string) => compileRuntimeChain([{
  dimension: "minecraft:overworld", pos: [0, 0, 0], kind: "impulse", facing: "south", conditional: false, auto: true, trackOutput: false, command,
}], ctx, "26.3", "snbt", new RuntimeState(), new Map());

it("runs the split fill in a chain, also when a store reads its result", () => {
  for (const fluid of ["water", "lava", "light"]) {
    const fill = `fill 0 0 0 1 0 0 stone replace ${fluid}`;
    for (const command of [fill, `execute store result score a b run ${fill}`]) {
      expect(chain(command), command).toMatchObject({skipped: [], unresolved: [], chain: {nativeCommands: [[command, lines(fill).join("\n")]]}});
    }
  }
  for (const mode of ["", " replace", " keep", " destroy"]) expect(chain(`execute store result score a b run fill 0 0 0 1 0 0 stone${mode}`), mode).toHaveProperty("chain");
  // Bedrock's count is wrong for the forms the runtime does not count.
  for (const mode of ["hollow", "outline"]) expect(chain(`execute store result score a b run fill 0 0 0 1 0 0 stone ${mode}`), mode).toHaveProperty("reason");
});

it("gives a fill beyond Bedrock's limit to the runtime, and names the forms that cannot be split (#1016)", () => {
  for (const fill of ["fill 84 -29 100 112 -1 144 ice replace water", "fill ~ ~ ~ ~28 ~28 ~44 stone", "fill 84 -29 100 112 -1 144 stone keep"]) {
    expect(rewriteCommand(fill, ctx), fill).toMatchObject({status: "unsupported", issues: [{message: expect.stringContaining("37845 ブロック")}]});
    expect(chain(fill), fill).toMatchObject({skipped: [], chain: {nativeCommands: [[fill, expect.stringMatching(/^fill /)]]}});
  }
  // The size of the box is known only at run time.
  expect(rewriteCommand("fill 0 0 0 ~ ~ ~ stone", ctx)).toMatchObject({issues: [{severity: "warning", message: expect.stringContaining("実行時に決まり")}]});
  for (const command of ["clone 0 0 0 31 31 32 100 0 0", "fill 0 0 0 31 31 32 stone hollow", "fill 0 0 0 31 31 32 stone outline"]) {
    const message = expect.stringMatching(/33792 ブロック.*分割に未対応/);
    expect(chain(command), command).toEqual({at: expect.anything(), reason: message});
    // Function lines: see tools/block-volume-report.data.test.ts.
    expect(rewriteNativeCommand(command, ctx), command).toMatchObject({status: "unsupported", issues: [{message}]});
  }
});
