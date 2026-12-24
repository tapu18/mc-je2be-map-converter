import { expect, it } from "vitest";
import { CommandParser, toCommandIR, type CommandTreeNode } from "../../command/parser.ts";
import { MappingLookup } from "../../mappings/mappings.ts";
import { normalizeCommandIR } from "../../command/normalize-command.ts";
import { rewriteCommand } from "../../command/rewrite.ts";
import { itemRuntime } from "../item/command.ts";

const literal = (children: Record<string, CommandTreeNode> = {}, executable = true): CommandTreeNode => ({type: "literal", executable, children});
const argument = (parser: string, children: Record<string, CommandTreeNode> = {}, executable = true): CommandTreeNode => ({type: "argument", parser, executable, children});
const tree: CommandTreeNode = {type: "root", children: {
  clear: literal({targets: argument("minecraft:entity", {item: argument("minecraft:item_predicate", {maxCount: argument("brigadier:integer")})})}),
  give: literal({targets: argument("minecraft:entity", {item: argument("minecraft:item_stack", {count: argument("brigadier:integer")})}, false)}, false),
  experience: literal(Object.fromEntries(["add", "set"].map(action => [action, literal({target: argument("minecraft:entity", {amount: argument("brigadier:integer", {levels: literal(), points: literal()})}, false)}, false)])), false),
  xp: {type: "literal", redirect: ["experience"]},
  spawnpoint: literal({targets: argument("minecraft:entity", {pos: argument("minecraft:block_pos", {rotation: argument("minecraft:rotation")})})}),
}};
const ctx = {
  parser: new CommandParser(tree, {version: "26.3", textFormat: "snbt"}),
  mappings: new MappingLookup({schemaVersion: 1, source: {repository: "test", revision: "test", javaVersion: "26.3", bedrockVersion: "test", sha256: {}}, blocks: [], items: [
    {javaId: "minecraft:diamond_sword", bedrockId: "minecraft:diamond_sword"},
    {javaId: "minecraft:iron_chain", bedrockId: "minecraft:iron_chain"},
    {javaId: "minecraft:white_wool", bedrockId: "minecraft:wool", data: 0},
    {javaId: "minecraft:red_wool", bedrockId: "minecraft:wool", data: 14},
    {javaId: "minecraft:white_bed", bedrockId: "minecraft:bed"},
    {javaId: "minecraft:red_bed", bedrockId: "minecraft:bed", data: 14},
    {javaId: "minecraft:birch_planks", bedrockId: "minecraft:birch_planks", data: 2},
    {javaId: "minecraft:arrow", bedrockId: "minecraft:arrow"},
    {javaId: "minecraft:spectral_arrow", bedrockId: "minecraft:arrow"},
    {javaId: "minecraft:writable_book", bedrockId: "minecraft:writable_book"},
    {javaId: "minecraft:written_book", bedrockId: "minecraft:written_book"},
  ]}),
  blockDefaults: () => undefined,
};
const rw = (source: string) => rewriteCommand(source, ctx);

it("preserves rewritten selectors while moving the experience amount before its target", () => {
  expect(rw("experience add @a[distance=..3] 12 points")).toMatchObject({command: "xp 12 @a[r=3]"});
  expect(rw("xp add @s -3 levels")).toMatchObject({command: "xp -3L @s"});
  expect(rw("experience add @s -3 points")).toMatchObject({status: "unsupported"});
  expect(rw("experience set @s 0 levels")).toMatchObject({status: "unsupported"});
});

it("clears all durability values unless the item mapping specifies a data variant", () => {
  expect(rw("clear @a[distance=..3] diamond_sword 2")).toMatchObject({command: "clear @a[r=3] minecraft:diamond_sword -1 2"});
  expect(rw("clear @s red_wool")).toMatchObject({command: "clear @s minecraft:wool 14 -1"});
  expect(rw("clear @s white_bed")).toMatchObject({command: "clear @s minecraft:bed 0 -1"});
  expect(rw("clear @s red_bed 2")).toMatchObject({command: "clear @s minecraft:bed 14 2"});
  expect(rw("clear @s birch_planks")).toMatchObject({command: "clear @s minecraft:birch_planks -1 -1"});
  expect(rw("clear @s arrow")).toMatchObject({command: "clear @s minecraft:arrow 0 -1"});
  expect(rw("clear @s diamond_sword 0")).toMatchObject({command: "clear @s minecraft:diamond_sword -1 0"});
});

it("diagnoses component, wildcard, tag and missing-item predicates", () => {
  for (const item of ["diamond_sword[damage=1]", "*", "#minecraft:logs", "unknown", "spectral_arrow"]) {
    expect(rw(`clear @s ${item}`)).toMatchObject({status: "unsupported"});
  }
});

it("leaves items that Bedrock's clear and give cannot name to the runtime (#974, #1231)", () => {
  for (const source of ["clear @s written_book", "clear @s minecraft:written_book 0", "give @s written_book", "give @s minecraft:written_book 3"]) {
    expect(rw(source)).toMatchObject({status: "unsupported", issues: [{message: expect.stringContaining("ランタイムが必要")}]});
    const parsed = ctx.parser.parse(source);
    if (!parsed.ok) throw Error(source);
    expect(itemRuntime.assess({status: "parsed", ir: toCommandIR(source, parsed.nodes)}).status).toBe("runtime");
  }
  expect(rw("clear @s writable_book")).toMatchObject({command: "clear @s minecraft:writable_book -1 -1"});
  expect(rw("give @s writable_book")).toMatchObject({status: "unchanged"});
});

it("makes spawnpoint defaults explicit and warns when dropping rotation", () => {
  expect(rw("spawnpoint")).toMatchObject({command: "spawnpoint @s ~ ~ ~"});
  expect(rw("spawnpoint @a[distance=..3]")).toMatchObject({command: "spawnpoint @a[r=3] ~ ~ ~"});
  expect(rw("spawnpoint @s 1 2 3 90 0")).toMatchObject({command: "spawnpoint @s 1 2 3", issues: [{severity: "warning"}]});
});

it("names the iron chain in give and clear from Java before 1.21.9 (#1401)", () => {
  const from = (sourceVersion: string, source: string) => rewriteCommand(source, {...ctx, sourceVersion});
  for (const version of ["1.20.4", "1.21.8"]) {
    expect(from(version, "give @s minecraft:chain")).toMatchObject({command: "give @s minecraft:iron_chain"});
    expect(from(version, "give @s chain 3")).toMatchObject({command: "give @s minecraft:iron_chain 3"});
    expect(from(version, "clear @s minecraft:chain 2")).toMatchObject({command: "clear @s minecraft:iron_chain -1 2"});
  }
  expect(from("1.21.8", "give @s diamond_sword")).toMatchObject({command: "give @s diamond_sword"});
  // Java 1.21.9 has no such item, and a tag keeps its own name.
  expect(from("1.21.9", "give @s minecraft:chain")).toMatchObject({status: "unsupported"});
  expect(normalizeCommandIR(toCommandIR("", read("clear @s #minecraft:chain")), "1.21.8"))
    .toMatchObject({ir: {command: {nodes: [{}, {value: {tag: true, id: "minecraft:chain"}}]}}});
});

function read(source: string) {
  const parsed = ctx.parser.parse(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.nodes;
}
