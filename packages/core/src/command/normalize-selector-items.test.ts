import { expect, it } from "vitest";
import { legacyInventory } from "../features/entity_nbt/equipment.ts";
import { nbt, type NbtCompound } from "../nbt/nbt.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import { CommandParser, toCommandIR, type CommandTreeNode } from "./parser.ts";

const pathTree: CommandTreeNode = {type: "root", children: {execute: {type: "literal", children: {if: {type: "literal", children: {data: {type: "literal", children: {
  entity: {type: "literal", children: {source: {type: "argument", parser: "minecraft:entity", properties: {type: "entities", amount: "single"}, children: {
    path: {type: "argument", parser: "minecraft:nbt_path", executable: true},
  }}}},
}}}}}}}};
function conditionPath(text: string, version: string) {
  const line = `execute if data entity @s ${text}`, parsed = new CommandParser(pathTree, {version, textFormat: "snbt"}).parse(line);
  if (!parsed.ok) throw parsed.error;
  const result = normalizeCommandIR(toCommandIR(line, parsed.nodes), version);
  if (!result.ok) throw Error(result.reason);
  const value = result.ir.context[0]!.nodes.at(-1)!.value;
  if (value?.kind !== "nbtPath") throw Error("expected a path");
  return value.path;
}
const tree: CommandTreeNode = {type: "root", children: {tag: {type: "literal", children: {targets: {
  type: "argument", parser: "minecraft:entity", properties: {type: "entities", amount: "multiple"}, executable: true,
}}}}};
function pattern(text: string, version: string): NbtCompound {
  const line = `tag @a[nbt=${text}]`, parsed = new CommandParser(tree, {version, textFormat: "snbt"}).parse(line);
  if (!parsed.ok) throw parsed.error;
  const result = normalizeCommandIR(toCommandIR(line, parsed.nodes), version);
  if (!result.ok) throw Error(result.reason);
  const value = result.ir.command!.nodes.at(-1)!.value;
  const argument = value?.kind === "selector" ? value.selector.arguments[0]!.value : undefined;
  if (argument?.kind !== "nbt" || argument.value.type !== "compound") throw Error("expected nbt=");
  return argument.value;
}
const data = (value: number) => nbt.compound({"minecraft:custom_data": nbt.compound({forge: nbt.int(value)})});

it("keeps armor slots in the Inventory of Java 1.21.4 and earlier (#893)", () => {
  expect(pattern("{Inventory:[{Slot:103b}]}", "1.21.4").value.has(legacyInventory)).toBe(true);
  expect(pattern("{Inventory:[{Slot:103b}]}", "1.21.5").value.has("Inventory")).toBe(true);
});

it("moves 1.20.4 stack tags of nbt= to components (#893)", () => {
  expect(pattern("{SelectedItem:{Count:2b,tag:{forge:1}}}", "1.20.4").value.get("SelectedItem"))
    .toEqual(nbt.compound({components: data(1), count: nbt.int(2)}));
  expect(pattern("{Inventory:[{Slot:103b,tag:{forge:501}}]}", "1.20.4").value.get(legacyInventory))
    .toEqual(nbt.list("compound", [nbt.compound({Slot: nbt.byte(103), components: data(501)})]));
  // Left as written, so the runtime reports them instead of comparing another type.
  for (const tag of ["{CustomModelData:3}", "{Damage:1}", "{}"]) {
    expect((pattern(`{SelectedItem:{tag:${tag}}}`, "1.20.4").value.get("SelectedItem") as NbtCompound).value.has("tag"), tag).toBe(true);
  }
});

it("rewrites the stacks in the root filter of a data condition (#1424)", () => {
  const filter = (value: NbtCompound) => ({kind: "filter", filter: value, compound: true});
  expect(conditionPath('{SelectedItem:{id:"a",Count:2b}}', "1.20.4"))
    .toEqual([filter(nbt.compound({SelectedItem: nbt.compound({id: nbt.string("a"), count: nbt.int(2)})}))]);
  expect(conditionPath("{Item:{Count:2b}}", "1.20.5")).toEqual([filter(nbt.compound({Item: nbt.compound({Count: nbt.byte(2)})}))]);
  // Paths with an old `tag` are #1427's.
  expect(() => conditionPath("{Item:{tag:{a:1}}}", "1.20.4")).toThrow("旧アイテム tag");
  expect(conditionPath('{Item:{components:{"minecraft:custom_model_data":3}}}', "1.21.3")).toEqual([filter(nbt.compound({Item: nbt.compound({
    components: nbt.compound({"minecraft:custom_model_data": nbt.compound({floats: nbt.list("float", [nbt.float(3)])})})})}))]);
  expect(conditionPath("{Inventory:[{Slot:103b}]}.Inventory", "1.21.4")).toEqual([
    filter(nbt.compound({[legacyInventory]: nbt.list("compound", [nbt.compound({Slot: nbt.byte(103)})])})), {kind: "key", key: legacyInventory}]);
});
