import { expect, it } from "vitest";
import { nbtToPlain } from "../java/world.ts";
import type { ArgumentValue } from "./arguments.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import { normalize1_20_3Names, upgrade1_20_3Data } from "./normalize-1-20-3.ts";
import { CommandParser, toCommandIR, type CommandIR, type CommandTreeNode } from "./parser.ts";
import { parseSnbt } from "./snbt.ts";
import type { NbtCompound } from "../nbt/nbt.ts";

const literal = (children: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "literal", children });
const arg = (parser: string, children?: Record<string, CommandTreeNode>): CommandTreeNode => ({ type: "argument", parser, executable: true, ...(children && { children }) });
const value = literal({ value: literal({ value: arg("minecraft:nbt_tag") }) });
const targets = (rest: Record<string, CommandTreeNode>) => ({
  entity: literal({ target: arg("minecraft:entity", rest) }), block: literal({ targetPos: arg("minecraft:block_pos", rest) }), storage: literal({ target: arg("minecraft:resource_location", rest) }),
});
const again = { redirect: ["execute"] };
const tree: CommandTreeNode = { type: "root", children: {
  setblock: literal({ pos: arg("minecraft:block_pos", { block: arg("minecraft:block_state") }) }),
  give: literal({ targets: arg("minecraft:entity", { item: arg("minecraft:item_stack") }) }),
  clear: literal({ targets: arg("minecraft:entity", { item: arg("minecraft:item_predicate") }) }),
  summon: literal({ entity: arg("minecraft:resource_location", { pos: arg("minecraft:vec3", { nbt: arg("minecraft:nbt_compound_tag") }) }) }),
  particle: literal({ name: arg("minecraft:particle") }),
  tellraw: literal({ targets: arg("minecraft:entity", { message: arg("minecraft:component") }) }),
  data: literal({ merge: literal(targets({ nbt: arg("minecraft:nbt_compound_tag") })), modify: literal(targets({ targetPath: arg("minecraft:nbt_path", { set: value, append: value }) })) }),
  execute: literal({
    if: literal({
      block: literal({ pos: arg("minecraft:block_pos", { block: { ...arg("minecraft:block_predicate"), ...again } }) }),
      entity: literal({ entities: { ...arg("minecraft:entity"), ...again } }),
      data: literal(targets({ path: { ...arg("minecraft:nbt_path"), ...again } })),
    }),
    run: { type: "literal" },
  }),
} };

const parse = (source: string, version = "1.20.2"): CommandIR => {
  const result = new CommandParser(tree, { version, textFormat: "json" }).parse(source);
  if (!result.ok) throw new Error(`${source}: ${JSON.stringify(result.error)}`);
  return toCommandIR(source, result.nodes);
};
const values = (ir: CommandIR): (ArgumentValue | undefined)[] => [...ir.context.flatMap(step => step.nodes), ...ir.command?.nodes ?? []].map(node => node.value);
const upgraded = (source: string) => {
  const result = normalize1_20_3Names(parse(source));
  if (!result.ok) throw new Error(result.reason);
  return values(result.ir);
};

it.each([
  // Arguments, and the NBT that commands write.
  ["setblock 0 0 0 minecraft:grass", "setblock 0 0 0 minecraft:short_grass"],
  ["setblock 0 0 0 grass", "setblock 0 0 0 short_grass"],
  ["execute if block 0 0 0 minecraft:grass", "execute if block 0 0 0 minecraft:short_grass"],
  ["give @a grass", "give @a short_grass"],
  ["clear @a minecraft:grass", "clear @a minecraft:short_grass"],
  ["particle block grass", "particle block short_grass"],
  ["particle item minecraft:grass", "particle item minecraft:short_grass"],
  ['give @a stone{CanPlaceOn:["minecraft:grass","grass","#minecraft:grass"],mine:"minecraft:grass"}', 'give @a stone{CanPlaceOn:["minecraft:short_grass","minecraft:short_grass","#minecraft:grass"],mine:"minecraft:grass"}'],
  ['setblock 0 0 0 chest{Items:[{id:"grass",Count:1b}]}', 'setblock 0 0 0 chest{Items:[{id:"minecraft:short_grass",Count:1b}]}'],
  ['give @a chest{BlockEntityTag:{Items:[{id:"minecraft:grass"}]}}', 'give @a chest{BlockEntityTag:{Items:[{id:"minecraft:short_grass"}]}}'],
  ['summon falling_block 0 0 0 {BlockState:{Name:"grass"},Passengers:[{id:"item",Item:{id:"minecraft:grass"}}]}', 'summon falling_block 0 0 0 {BlockState:{Name:"minecraft:short_grass"},Passengers:[{id:"item",Item:{id:"minecraft:short_grass"}}]}'],
  ['data modify entity @s HandItems[0].id set value "minecraft:grass"', 'data modify entity @s HandItems[0].id set value "minecraft:short_grass"'],
  ['data modify block 0 0 0 Items append value {id:"minecraft:grass"}', 'data modify block 0 0 0 Items append value {id:"minecraft:short_grass"}'],
  ['data merge entity @s {block_state:{Name:"minecraft:grass"}}', 'data merge entity @s {block_state:{Name:"minecraft:short_grass"}}'],
  // Conditions. Java writes the namespace, so one without it matches nothing.
  ['execute if entity @e[nbt={Item:{id:"minecraft:grass"}}]', 'execute if entity @e[nbt={Item:{id:"minecraft:short_grass"}}]'],
  ['execute if data entity @s Inventory[{id:"minecraft:grass"}]', 'execute if data entity @s Inventory[{id:"minecraft:short_grass"}]'],
  ['execute if data entity @s {SelectedItem:{id:"minecraft:grass"}}', 'execute if data entity @s {SelectedItem:{id:"minecraft:short_grass"}}'],
  ['execute if block 0 0 0 chest{Items:[{id:"minecraft:grass"}]}', 'execute if block 0 0 0 chest{Items:[{id:"minecraft:short_grass"}]}'],
])("reads %s as the current names (#1667)", (old, current) => {
  expect(upgraded(old)).toEqual(values(parse(current)));
});

it.each([
  'data modify storage a:b x set value {id:"minecraft:grass",Item:{id:"minecraft:grass"}}',
  'data modify entity @s data.Item set value {id:"minecraft:grass"}',
  'summon marker 0 0 0 {data:{Item:{id:"minecraft:grass"}},Tags:["grass"]}',
  'execute if data storage a:b {Item:{id:"minecraft:grass"}}',
  'execute if entity @e[nbt={Item:{id:"grass"}}]',
  'give @a stone{id:"minecraft:grass",mine:{Items:[{id:"minecraft:grass"}]}}',
  "setblock 0 0 0 minecraft:grass_block",
  "execute if block 0 0 0 #minecraft:grass",
  // Texts that later releases read alike keep the author's spelling.
  `summon marker 0 0 0 {CustomName:'{ "text" : "a" }'}`,
])("leaves %s as it is", source => {
  expect(upgraded(source)).toEqual(values(parse(source)));
});

it("starts at the releases that know the old name", () => {
  const id = (version: string) => {
    const result = normalizeCommandIR(parse("setblock 0 0 0 minecraft:grass", version), version);
    return result.ok && values(result.ir).flatMap(value => value?.kind === "block" ? value.id : []);
  };
  expect(["1.20", "1.20.2", "1.20.3", "1.20.4"].map(id)).toEqual([["minecraft:short_grass"], ["minecraft:short_grass"], ["minecraft:grass"], ["minecraft:grass"]]);
});

it("rewrites the lenient texts of names, signs and items", () => {
  const plain = (data: string) => nbtToPlain(upgrade1_20_3Data(parseSnbt(data) as NbtCompound));
  expect(plain(`{CustomName:'{"text":"a","color":"nocolor"}',front_text:{messages:['{"text":5}','"b"']},Item:{id:"stone",tag:{display:{Name:'{"text":"a","bold":"true"}',Lore:['1.50']},mine:'{"text":5}'}}}`)).toEqual({
    CustomName: '{"text":"a"}', front_text: { messages: ['{"text":"5"}', '"b"'] },
    Item: { id: "stone", tag: { display: { Name: '{"text":"a","bold":true}', Lore: ['{"text":"1.50"}'] }, mine: '{"text":5}' } },
  });
});

it("reads the texts of commands by their release", () => {
  const text = (source: string, version: string) => values(parse(source, version)).find(value => value?.kind === "text");
  const line = 'tellraw @a {"text":"a","color":"nocolor","bold":"true","italic":1}';
  expect(text(line, "1.20.2")).toEqual(text('tellraw @a {"text":"a","bold":true,"italic":false}', "1.20.4"));
  expect(text(line, "1.20.4")).not.toEqual(text(line, "1.20.2"));
  // Java 1.20.2 does not load a function with this line.
  expect(new CommandParser(tree, { version: "1.20.2", textFormat: "json" }).parse('tellraw @a {"text":null}').ok).toBe(false);
});
