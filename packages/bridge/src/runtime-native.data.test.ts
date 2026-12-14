import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { paths } from "./paths.ts";
import { CommandParser, compileMacroTemplate, macroStaticBlocks, toCommandIR, rewriteNativeCommand, rewriteRuntimeNative, runtimeBlockTable, MappingLookup, type CommandTreeNode, type MappingTables } from "@je2be/core";
import { loadBlockDefaults } from "@je2be/converter";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const mappings = new MappingLookup({schemaVersion: 1, source: {
  repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {},
}, blocks: [], items: []});
const parse = (source: string) => {
  const result = parser.parse(source);
  if (!result.ok) throw Error(result.error.message);
  let ir = toCommandIR(source, result.nodes);
  while (ir.command?.run) ir = ir.command.run;
  return ir.command!;
};

it.each([
  "tag @e[tag=shape,limit=1] add tagged",
  "execute as @e[tag=shape] at @s run tag @s remove tagged",
  "execute positioned 8 -60 8 run tp @e[tag=mover,limit=1] 14 -60 14",
  "return run execute positioned 8 -60 8 run teleport @e[tag=mover] ~1 ~ ~",
  "tp @e[tag=mover] ~ ~ ~ facing entity @e[tag=shape,limit=1] feet",
  "tp @e[tag=mover] ~ ~ ~ facing entity @e[tag=shape,limit=1] eyes",
  "kill",
  "kill @e[type=minecraft:experience_orb,limit=1]",
  "summon minecraft:experience_orb ~ ~ ~",
  "summon minecraft:zombie ~ ~ ~ {Tags:[foo]}",
  "effect give @e[tag=shape] minecraft:speed 3 1 true",
  "experience add @a 3 levels",
  "xp add @a 3 levels",
  "spawnpoint @a ~ ~ ~",
  "setworldspawn ~ ~ ~",
  "gamemode creative @a",
  "weather clear 30s",
  "difficulty hard",
  "gamerule advance_time false",
  "say hello @e[tag=shape,limit=1]",
  "recipe give @a minecraft:stick",
  "tag @e[nbt={Tags:[foo]}] add bar",
])("matches the conversion rewriter for the concrete terminal: %s", source => {
  expect(rewriteRuntimeNative(parse(source), source)).toEqual(rewriteNativeCommand(source, {
    parser, mappings, blockDefaults: () => undefined,
  }));
});

it.each(["team add foo", "bossbar add test:bar \"bar\"", "particle minecraft:flame ~ ~ ~"])("gives a reason instead of passing Java through: %s", source => {
  expect(rewriteRuntimeNative(parse(source), source)).toMatchObject({status: "unsupported", issues: [
    {severity: "unsupported", message: expect.stringMatching(/未対応|対応表が必要/)},
  ]});
});

// #692: a concrete macro setblock rewrites with only the rows of the blocks the template names outside its holes.
it("rewrites macro block placements with the rows collected at conversion", () => {
  // The check job has no Geyser table; a small table in its shape keeps the comparison with the conversion rewriter.
  const log = (axis: string) => ({java: {id: "minecraft:oak_log", states: {axis}}, bedrock: {id: "minecraft:oak_log", states: {pillar_axis: axis}}});
  const full = new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, items: [], blocks: [
    ...["x", "y", "z"].map(log),
    ...["gold_block", "dirt", "stone"].map(name => ({java: {id: `minecraft:${name}`, states: {}}, bedrock: {id: `minecraft:${name}`, states: {}}})),
  ]} satisfies MappingTables);
  const blockDefaults = loadBlockDefaults(paths.blocksReport);
  const template = (line: string) => {
    const result = compileMacroTemplate(parser, line, "26.3");
    if (!result.ok) throw Error(result.reason);
    return result.ir;
  };
  const templates = [
    "$setblock $(x) $(y) $(z) minecraft:gold_block",
    "$fill $(from) $(to) minecraft:oak_log[axis=x]",
    "$execute if block ~ ~ ~ minecraft:stone run setblock $(x) 0 0 minecraft:dirt",
  ];
  expect(templates.map(line => macroStaticBlocks(template(line)))).toEqual([
    ["minecraft:gold_block"], ["minecraft:oak_log"], ["minecraft:dirt"],
  ]);
  const table = runtimeBlockTable(templates.flatMap(line => macroStaticBlocks(template(line))), full, blockDefaults);
  expect(Object.keys(table.defaults)).toEqual(["minecraft:oak_log"]);
  expect(table.blocks).toHaveLength(5);
  for (const source of ["setblock 61 -57 23 minecraft:gold_block", "fill 0 0 0 1 1 1 minecraft:oak_log[axis=x]", "setblock 0 0 0 minecraft:oak_log"]) {
    const rewritten = rewriteRuntimeNative(parse(source), source, table);
    expect(rewritten).toEqual(rewriteNativeCommand(source, {parser, mappings: full, blockDefaults}));
    expect(rewritten.status).not.toBe("unsupported");
  }
  const placed = "setblock 0 0 0 minecraft:oak_log";
  // The Java default axis=y comes from the collected defaults.
  expect(rewriteRuntimeNative(parse(placed), placed, table)).toMatchObject({command: expect.stringContaining('"pillar_axis"="y"')});
  // Only the execute condition names stone, so it was not collected and still fails with a reason.
  expect(rewriteRuntimeNative(parse("setblock 0 0 0 minecraft:stone"), "setblock 0 0 0 minecraft:stone", table))
    .toMatchObject({status: "unsupported"});
  expect(rewriteRuntimeNative(parse("setblock 0 0 0 minecraft:gold_block"), "setblock 0 0 0 minecraft:gold_block"))
    .toMatchObject({status: "unsupported", issues: [{message: expect.stringContaining("対応表が必要")}]});
});
