import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { paths } from "./paths.ts";
import { CommandParser, toCommandIR, rewriteNativeCommand, rewriteRuntimeNative, MappingLookup, type CommandTreeNode } from "@je2be/core";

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
