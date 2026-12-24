import { describe, expect, it } from "vitest";
import { readNbtPath } from "../../command/arguments.ts";
import { StringReader } from "../../command/reader.ts";
import { nbt, type NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { equipmentReadProblem, matchVirtualEntityPath, unsupportedEntityCondition, unsupportedEntityPath, unsupportedEntityWrite } from "./virtual.ts";

const path = (s: string) => readNbtPath(new StringReader(s));

describe("item components the runtime cannot read (#1190)", () => {
  it("rejects reads, conditions and writes that refer to such a component", () => {
    expect(unsupportedEntityPath(path('equipment.head.components."minecraft:profile".name'))).toBe("item component minecraft:profile cannot be read");
    expect(unsupportedEntityPath(path('Inventory[{components:{"minecraft:lore":[]}}].count'))).toBe("item predicate refers to an unavailable component");
    expect(unsupportedEntityCondition(path('SelectedItem.components."minecraft:trim"'))).toBe("item component minecraft:trim cannot be read");
    expect(unsupportedEntityWrite(path('equipment.head.components."minecraft:profile"'))).toBe("item component minecraft:profile cannot be read");
  });

  it("accepts the components the runtime reads", () => {
    for (const name of ["damage", "enchantment_glint_override", "item_name", "custom_data", "custom_model_data"]) {
      expect(unsupportedEntityPath(path(`SelectedItem.components."minecraft:${name}"`))).toBeUndefined();
      expect(unsupportedEntityPath(path(`Inventory[{components:{"minecraft:${name}":1b}}].count`))).toBeUndefined();
    }
    expect(unsupportedEntityPath(path("equipment.head.components"))).toBeUndefined();
  });
});

describe("item fields in the root filter of a condition (#1424)", () => {
  const entity = (type: string): RuntimeEntity => ({id: "1", type, tags: ["a"], dimension: "minecraft:overworld", position: [1, 2, 3], rotation: [0, 0], eyeHeight: 0});
  const stack = nbt.compound({id: nbt.string("minecraft:clock"), count: nbt.int(2)});
  const host = {
    readEntityItemNbt: (_id: string, parts: Parameters<typeof getNbtPath>[1]) => ({ok: true, values: getNbtPath(nbt.compound({Item: stack, SelectedItem: stack}), parts)}),
  } as unknown as ExecutionHost;
  const match = (type: string, text: string): NbtTag[] | string => {
    const result = matchVirtualEntityPath(host, entity(type), path(text));
    return result.ok ? result.values : result.error;
  };

  it("accepts the stacks that nbt= compares and names what it cannot read", () => {
    for (const text of ['{SelectedItem:{id:"minecraft:clock"}}', '{Item:{count:1,components:{"minecraft:custom_data":{a:1}}},Pos:[]}',
      '{Item:{}}.Item.count', '{Inventory:[{Slot:0b}]}', '{equipment:{head:{}}}']) expect(unsupportedEntityCondition(path(text)), text).toBeUndefined();
    for (const [text, reason] of [
      ["{Item:{tag:{a:1}}}", "the root filter cannot read Item.tag"], ["{EnderItems:[]}", "the root filter cannot read EnderItems"],
      ["{Item:{},Brain:{}}", "Brain"], ["{HandItems:[]}", "HandItems"], ['{Item:{}}.Item.components."minecraft:lore"', "minecraft:lore"],
    ] as const) expect(unsupportedEntityCondition(path(text)), text).toContain(reason);
  });

  it("needs every key to match before it reads the rest of the path", () => {
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"}}')).toHaveLength(1);
    expect(match("minecraft:item", '{Item:{id:"minecraft:apple"}}')).toEqual([]);
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"},Pos:[1d]}.Item.count')).toEqual([nbt.int(2)]);
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"},Pos:[9d]}.Item.count')).toEqual([]);
    expect(match("minecraft:item", '{Item:{id:"minecraft:clock"}}.Pos[0]')).toEqual([nbt.double(1)]);
    expect(match("minecraft:item", '{SelectedItem:{}}')).toEqual([]);
    expect(match("minecraft:zombie", "{equipment:{}}")).toContain("cannot read equipment of minecraft:zombie");
  });

  it("judges carried items by the target's type", () => {
    expect(equipmentReadProblem(path("{equipment:{head:{}}}"), "minecraft:player")).toBeUndefined();
    expect(equipmentReadProblem(path("{equipment:{head:{}}}"), undefined)).toHaveProperty("warning");
    expect(equipmentReadProblem(path("{Inventory:[]}"), "minecraft:zombie")).toHaveProperty("rejection");
    expect(equipmentReadProblem(path("{Item:{}}.equipment.head"), "minecraft:cow")).toHaveProperty("rejection");
    expect(equipmentReadProblem(path("{Item:{}}"), "minecraft:cow")).toBeUndefined();
  });
});
