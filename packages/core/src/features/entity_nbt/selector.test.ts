import { describe, expect, it } from "vitest";
import type { EntitySelector } from "../../command/arguments.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import type { RuntimeEntity } from "../../runtime/context.ts";
import { matchesEntityNbt, unsupportedSelectorNbt } from "./selector.ts";

const snbt = (text: string) => parseSnbt(text) as NbtCompound;
const selector = (variable: string, text: string, type?: string): EntitySelector => ({variable, arguments: [
  ...(type ? [{key: "type", value: {kind: "resource" as const, id: type, tag: false}, negated: false}] : []),
  {key: "nbt", value: {kind: "nbt", value: snbt(text)}, negated: false},
]});
const entity = (type: string): RuntimeEntity => ({id: "1", type, tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 0});

describe("carried items in nbt= (#893)", () => {
  it("accepts player fields and names the part it cannot read", () => {
    for (const text of ["{Inventory:[]}", '{Inventory:[{Slot:0b,id:"a",count:1,components:{"minecraft:custom_data":{a:1}}}]}',
      "{equipment:{}}", '{equipment:{feet:{id:"a"},offhand:{}}}', "{Inventory:{}}"]) {
      for (const variable of ["a", "p", "r", "s"]) expect(unsupportedSelectorNbt(selector(variable, text)), text).toBeUndefined();
      expect(unsupportedSelectorNbt(selector("e", text, "minecraft:player")), text).toBeUndefined();
    }
    for (const [variable, text, reason] of [
      ["e", "{Inventory:[]}", "Inventory of entities other than players"], ["n", "{equipment:{}}", "equipment of entities other than players"],
      ["a", "{equipment:{body:{}}}", "equipment.body"], ["a", "{equipment:{feet:{Slot:0b}}}", "equipment.feet.Slot"],
      ["a", "{SelectedItem:{Slot:0b}}", "SelectedItem.Slot"], ["a", '{Inventory:[{id:"a"},{tag:{a:1}}]}', "Inventory.tag"],
      ["a", '{Inventory:[{components:{"minecraft:lore":[]}}]}', "Inventory.components"], ["a", "{EnderItems:[]}", "EnderItems"],
    ] as const) expect(unsupportedSelectorNbt(selector(variable, text)), text).toContain(`nbt= cannot read ${reason}`);
  });
  it("reports other entities at run time instead of treating them as a mismatch", () => {
    expect(matchesEntityNbt(undefined, entity("minecraft:villager"), snbt("{Inventory:[]}"))).toContain("Inventory of minecraft:villager");
    expect(matchesEntityNbt(undefined, entity("minecraft:villager"), snbt("{SelectedItem:{}}"))).toBe(false);
    expect(matchesEntityNbt(undefined, entity("minecraft:player"), snbt("{Inventory:[{}]}"))).toContain("host cannot read item fields");
  });
});
