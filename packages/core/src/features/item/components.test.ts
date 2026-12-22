import { expect, it } from "vitest";
import { ARGUMENT_PARSERS, type ArgumentValue, type ItemPredicateTest } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import { StringReader } from "../../command/reader.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { BlockMapping } from "../../mappings/mappings.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { componentStackSpec, comparesStoredComponent, losesItemEffect, lossWarnings, matchesStoredComponent, nbtItemBlocks, prepareItemBlocks, stackSpec, type Losses } from "./components.ts";

const rows: Record<string, string[]> = {"minecraft:stone": ["minecraft:stone"], "minecraft:oak_slab": ["minecraft:oak_slab", "minecraft:oak_double_slab", "minecraft:oak_slab"]};
const placementRows = (id: string): BlockMapping[] => (rows[id] ?? []).map(bedrock => ({java: {id, states: {}}, bedrock: {id: bedrock, states: {}}}));
const parse = (kind: "item_stack" | "item_predicate", source: string) => ARGUMENT_PARSERS["minecraft:" + kind]!(new StringReader(source), undefined, {version: "26.3", textFormat: "snbt"});
function spec(source: string, json = false) {
  const value = parse("item_stack", source) as Extract<ArgumentValue, {kind: "item"}>;
  const ir: CommandIR = {source, context: [], command: {name: "give", nodes: [{kind: "argument", name: "item", parser: "minecraft:item_stack", start: 0, end: source.length, value}]}};
  prepareItemBlocks(ir, {placementRows});
  return stackSpec(value, 1, json);
}

it("maps components that Bedrock has without a warning", () => {
  expect(spec("stone_pickaxe[damage=3,unbreakable={},can_break=[{blocks:['stone','oak_slab']}],can_place_on={predicates:[{blocks:'stone'}]},custom_data={a:1b},custom_name='Key']")).toMatchObject({
    stack: {
      id: "minecraft:stone_pickaxe", damage: 3, unbreakable: true, name: "Key",
      canBreak: ["minecraft:stone", "minecraft:oak_slab", "minecraft:oak_double_slab"], canPlaceOn: ["minecraft:stone"],
    }, warnings: [],
  });
  expect(spec("stone[item_name='A',custom_name='B']")).toMatchObject({stack: {name: "B"}});
  expect(spec("stone[custom_name='B',item_name='A']")).toMatchObject({stack: {name: "B"}});
});

it("rejects block predicates that Bedrock cannot list", () => {
  for (const value of ["{}", "{blocks:'#logs'}", "{blocks:'stone',state:{a:'b'}}", "{blocks:'demo:unknown'}", "[{blocks:'stone'},{}]"]) {
    expect(spec(`stone[can_break=${value}]`)).toBe("アイテムのコンポーネント minecraft:can_break をこの値で再現できない");
  }
});

it("delivers items whose look or use differs, with one warning of each kind", () => {
  const result = spec("stone[tooltip_display={},item_model='a:b',food={nutrition:1,saturation:1},attribute_modifiers=[],custom_model_data={floats:[1,2.5d],flags:[]}]");
  if (typeof result === "string") throw Error(result);
  expect(result.stack.compared).toEqual(parseSnbt("{'minecraft:custom_model_data':{floats:[1.0f,2.5f]}}"));
  expect(result.warnings.map(losesItemEffect)).toEqual([false, true]);
  expect(result.warnings[1]).toBe("アイテムの効果: minecraft:food、minecraft:attribute_modifiers は BE で再現しない");
  expect(spec("stone[entity_data={id:'pig'}]")).toBe("アイテムのコンポーネント minecraft:entity_data をこの値で再現できない");
});

it("keeps text within the Bedrock limits and reports what changes", () => {
  const long = spec(`stone[custom_name='${"あ".repeat(86)}']`);
  expect(long).toMatchObject({stack: {name: "あ".repeat(85)}, warnings: [expect.stringContaining("255 バイト")]});
  expect(spec("stone[lore=[{text:'a',strikethrough:true,color:'#ff0000'}]]")).toMatchObject({warnings: [expect.stringMatching(/16進.*取り消し線/)]});
  expect(spec("stone[custom_name={translate:'a'}]")).toEqual(expect.any(String));
  expect(spec("stone[item_name='{\"text\":\"A\"}']", true)).toMatchObject({stack: {name: "A", compared: parseSnbt("{'minecraft:item_name':{text:'A'}}")}});
});

it("gives block NBT the same stacks and differences as give (#1059)", () => {
  const block = (id: string, source: string) => {
    const components = parseSnbt(source) as NbtCompound, losses: Losses = {looks: [], effects: []};
    const blocks = nbtItemBlocks(components, {placementRows});
    const stack = componentStackSpec("minecraft:" + id, components, false, java => blocks?.[java], losses);
    return typeof stack === "string" ? stack : {stack, warnings: lossWarnings(losses)};
  };
  for (const [id, components] of [
    ["stone_pickaxe", {damage: "3", unbreakable: "{}", can_break: "[{blocks:['stone','oak_slab']}]", can_place_on: "{predicates:[{blocks:'stone'}]}", custom_data: "{a:1b}"}],
    ["iron_sword", {custom_name: "{text:'A',color:'#123456'}", lore: "[{text:'a',strikethrough:true}]", enchantment_glint_override: "1b", tooltip_display: "{hide_tooltip:1b}", item_model: "'a:b'"}],
    ["iron_sword", {item_name: "'A'", custom_model_data: "{floats:[1.0f]}", food: "{nutrition:1,saturation:1.0f}", enchantments: "{'minecraft:sharpness':9}"}],
    ["stone", {entity_data: "{id:'pig'}"}], ["stone", {damage: "-1"}], ["stone", {can_break: "{blocks:'demo:unknown'}"}],
  ] as const) {
    const entries = Object.entries(components);
    const expected = spec(`${id}[${entries.map(([key, value]) => `${key}=${value}`).join(",")}]`);
    expect(block(id, `{${entries.map(([key, value]) => `"minecraft:${key}":${value}`).join(",")}}`), id).toEqual(expected);
  }
  // Java before 1.21.4 stores one number.
  expect(block("bow", "{custom_model_data:5}")).toMatchObject({stack: {compared: parseSnbt("{'minecraft:custom_model_data':5}")}, warnings: [expect.any(String)]});
});

it("compares stored components like Java", () => {
  const test = (source: string): ItemPredicateTest => (parse("item_predicate", `*[${source}]`) as Extract<ArgumentValue, {kind: "itemPredicate"}>).alternatives[0]![0]!;
  const stored = parseSnbt("{floats:[2.0f],strings:['3']}");
  const matches = (source: string, tag = stored, id = "minecraft:stone") => matchesStoredComponent(test(source), tag, id);
  expect(matches("custom_model_data={strings:['3'],floats:[2],flags:[]}")).toBe(true);
  expect(matches("custom_model_data={strings:['3']}")).toBe(false);
  expect(matches("custom_model_data")).toBe(true);
  expect(matchesStoredComponent(test("enchantment_glint_override=true"), undefined, "minecraft:written_book")).toBe(true);
  expect(matchesStoredComponent(test("enchantment_glint_override"), undefined, "minecraft:stone")).toBe(false);
  expect(comparesStoredComponent(test("custom_model_data~{}"))).toBe(false);
  expect(comparesStoredComponent(test("damage=1"))).toBe(false);
});
