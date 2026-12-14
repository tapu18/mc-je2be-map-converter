import { expect, it } from "vitest";
import type { CommandIR } from "../../command/parser.ts";
import { deserializeStorage } from "../../command/ir-codec.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";
import { RuntimeState } from "../../runtime/command.ts";
import { defaultExecutionContext } from "../../runtime/context.ts";
import { loadDatapacks } from "../../runtime/datapacks.ts";
import { lootCommandRejection } from "./command.ts";
import { rollLoot } from "./evaluate.ts";
import { readLootTable } from "./read-table.ts";
import { lootConditions, type LootFunction } from "./table.ts";

const context = defaultExecutionContext();
const item = (name: string, rest: object = {}) => ({type: "item", name, ...rest});
const one = (entry: object, rest: object = {}) => ({pools: [{rolls: 1, entries: [entry], ...rest}]});

/** Compile tables as the converter does, send them through JSON, and roll `a:main`. */
function roll(tables: Record<string, unknown>, version = "26.3", random = () => 0) {
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined, random});
  const lootTables = Object.fromEntries(Object.entries(tables).map(([id, raw]) => [id, readLootTable(raw, undefined, version).table!]));
  loadDatapacks(state, JSON.parse(JSON.stringify({schemaVersion: 1, packs: [{functions: {}, tags: {}, lootTables}]})));
  return rollLoot(state, "a:main", context);
}
const ids = (result: ReturnType<typeof roll>) => typeof result === "string" ? result : result.map(stack => stack && `${stack.id.slice(10)}*${stack.amount}`);
/** The functions read for one item, as the pack holds them. */
function functions(list: object[], version: string): LootFunction[] {
  const {table, problems} = readLootTable(one(item("stick", {functions: list})), undefined, version);
  expect(problems).toEqual([]);
  return table!.pools[0]!.entries[0]!.functions ?? [];
}

it("settles fractional numbers as each version does: 26.3 truncates, earlier ones round (#894)", () => {
  const table = (field: string, type: string) => ({pools: [{rolls: 1.6, entries: [item("stone", {[field]: [{[type]: "set_count", count: 2.5}]})]}]});
  expect(ids(roll({"a:main": table("modifier", "type")}))).toEqual(["stone*2"]);
  for (const version of ["1.20.4", "1.21.4", "26.2"]) expect(ids(roll({"a:main": table("functions", "function")}, version))).toEqual(["stone*3", "stone*3"]);
});

it("ignores the field names of other versions, as Java does (#894)", () => {
  const both = one(item("stone", {functions: [{function: "set_count", count: 5}], modifier: {type: "set_count", count: 7}}));
  expect(ids(roll({"a:main": both}))).toEqual(["stone*7"]);
  expect(ids(roll({"a:main": both}, "1.21.4"))).toEqual(["stone*5"]);
  expect(readLootTable(one(item("stone", {functions: {function: "set_count", count: 5}})), undefined, "1.21.4")).toMatchObject({problems: ["定義を読めない: expected array"]});
});

it("gives JSON numbers of custom_data the smallest type and keeps the types of SNBT (#894)", () => {
  const expected = parseSnbt("{a:1b,b:300s,c:70000,d:5000000000L,e:1.5f,f:0.1d,g:1b}");
  const [json] = functions([{function: "set_custom_data", tag: {a: 1, b: 300, c: 70000, d: 5e9, e: 1.5, f: 0.1, g: true}}], "1.21.4");
  const [snbt] = functions([{function: "set_custom_data", tag: "{a:1,b:2d}"}], "1.21.4");
  expect(json?.kind === "data" && deserializeStorage(json.tag)).toEqual(expected);
  expect(snbt?.kind === "data" && deserializeStorage(snbt.tag)).toEqual(parseSnbt("{a:1,b:2d}"));
});

it("turns set_nbt of 1.20.4 into custom data and model data, and reports the other keys (#894)", () => {
  const read = readLootTable(one(item("stick", {functions: [{function: "set_nbt", tag: "{mine:1b,CustomModelData:3,Unbreakable:1b}"}]})), undefined, "1.20.4");
  expect(read.problems).toEqual(["旧アイテム NBT の Unbreakable は未対応"]);
  const result = roll({"a:main": one(item("stick", {functions: [{function: "set_nbt", tag: "{mine:1b,CustomModelData:3}"}]}))}, "1.20.4");
  expect(result).toMatchObject([{id: "minecraft:stick", customData: parseSnbt("{mine:1b}")}]);
  expect(readLootTable(one(item("stick", {functions: [{function: "set_nbt", tag: "{mine:1b}"}]})), undefined, "1.21.4").problems)
    .toEqual(["アイテム修飾子 minecraft:set_nbt は未対応で、適用しない"]);
});

it("applies functions from the entry to the pool to the table, and edits lore by mode (#894)", () => {
  const count = (n: number, add = false) => ({type: "set_count", count: n, add});
  expect(ids(roll({"a:main": {modifier: count(1, true), pools: [{rolls: 1, modifier: count(10, true), entries: [item("stone", {modifier: count(2)})]}]}}))).toEqual(["stone*13"]);
  const lore = (mode: string, lines: string[], rest = {}) => ({type: "set_lore", mode, lore: lines, ...rest});
  const result = roll({"a:main": one(item("stone", {modifier: [lore("replace_all", ["a", "b", "c"]), lore("append", ["d"]), lore("insert", ["x"], {offset: 1}), lore("replace_section", ["y"], {offset: 2, size: 2})]}))});
  expect(JSON.stringify(result)).toMatch(/a.*x.*y.*d/);
  expect(JSON.stringify(result)).not.toMatch(/"b"|"c"/);
});

it("chooses by weight, stops alternatives at the first success and keeps empty stacks (#894)", () => {
  const pool = (...entries: object[]) => ({"a:main": {pools: [{rolls: 1, entries}]}});
  const weighted = pool(item("stone", {weight: 1}), item("dirt", {weight: 0}), item("sand", {weight: 3}));
  expect(ids(roll(weighted, "26.3", () => 0.2))).toEqual(["stone*1"]);
  expect(ids(roll(weighted, "26.3", () => 0.25))).toEqual(["sand*1"]);
  const never = {condition: {type: "random_chance", chance: 0}};
  expect(ids(roll(pool({type: "alternatives", children: [item("stone", never), item("dirt"), item("sand")]})))).toEqual(["dirt*1"]);
  expect(ids(roll(pool({type: "sequence", children: [item("stone"), item("dirt", never), item("sand")]}), "26.3", () => 0.99))).toEqual(["stone*1"]);
  expect(ids(roll(pool(item("stone", {modifier: {type: "set_count", count: 0}}))))).toEqual([undefined]);
  expect(ids(roll(pool({type: "empty"})))).toEqual([]);
});

it("skips unsupported functions but fails on unsupported entries, conditions and missing tables (#894)", () => {
  const enchant = one(item("stone", {modifier: [{type: "enchant_randomly"}, {type: "set_count", count: 4}]}));
  expect(readLootTable(enchant).problems).toEqual(["アイテム修飾子 minecraft:enchant_randomly は未対応で、適用しない"]);
  expect(ids(roll({"a:main": enchant}))).toEqual(["stone*4"]);
  const rain = {type: "weather_check", raining: true};
  // The item arrives without the change that depends on the unknown condition.
  expect(ids(roll({"a:main": one(item("stone", {modifier: {type: "set_count", count: 4, condition: rain}}))}))).toEqual(["stone*1"]);
  expect(roll({"a:main": one(item("stone", {condition: rain}))})).toContain("weather_check");
  expect(roll({"a:main": one({type: "dynamic", name: "a:b"})})).toContain("minecraft:dynamic");
  expect(roll({"a:main": one({type: "loot_table", value: "a:none"})})).toBe("ルートテーブル a:none がデータパックにない");
  expect(roll({"a:main": one({type: "loot_table", value: "a:main"})})).toContain("入れ子が深すぎる");
  expect(roll({"a:main": {pools: [{rolls: 20_000, entries: [item("stone")]}]}})).toContain("10000 回を超えた");
});

it("fixes the conditions that this loot source decides (#894)", () => {
  const when = (type: string) => ids(roll({"a:main": one(item("stone", {condition: {type}}))}));
  expect([when("survives_explosion"), when("killed_by_player"), when("match_tool")]).toEqual([["stone*1"], [], []]);
});

it("reports an item without one Bedrock item, and the tables and conditions a table reaches (#894)", () => {
  const mappings = {scriptItem: (id: string) => id === "minecraft:stone" ? id : undefined} as unknown as MappingLookup;
  const read = readLootTable({pools: [{rolls: 1, entries: [item("dragon_egg"), {type: "loot_table", value: "b:c"}]}]}, mappings);
  expect(read).toMatchObject({problems: ["Script API で一意に扱える BE のアイテム ID がない: minecraft:dragon_egg"], references: ["b:c"]});
  const inner = readLootTable(one(item("stone", {condition: {type: "random_chance", chance: 1}}))).table!;
  expect(lootConditions("a:main", new Map([["a:main", read.table!], ["b:c", inner]]))).toHaveLength(1);
});

it("accepts loot lines only with a data pack table as the source (#894)", () => {
  const literal = (name: string) => ({kind: "literal" as const, name, start: 0, end: 0});
  const table = {...literal("loot_table"), kind: "argument" as const, value: {kind: "resource" as const, id: "a:main", tag: false}};
  const line = (source: string, value: object = table) => ({source: "", context: [], command: {name: "loot",
    nodes: [literal("insert"), {...literal("pos"), kind: "argument"}, literal(source), value]}}) as unknown as CommandIR;
  expect(lootCommandRejection(line("loot"))).toBeUndefined();
  expect(lootCommandRejection(line("loot"), new Set(["a:main"]))).toBeUndefined();
  expect(lootCommandRejection(line("loot"), new Set())).toBe("ルートテーブル a:main がデータパックにない");
  expect(lootCommandRejection(line("mine"))).toBe("loot の入力 mine は未対応");
});
