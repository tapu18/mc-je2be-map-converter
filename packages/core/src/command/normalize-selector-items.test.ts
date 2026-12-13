import { expect, it } from "vitest";
import { legacyInventory } from "../features/entity_nbt/equipment.ts";
import { nbt, type NbtCompound } from "../nbt/nbt.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import { CommandParser, toCommandIR, type CommandTreeNode } from "./parser.ts";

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
