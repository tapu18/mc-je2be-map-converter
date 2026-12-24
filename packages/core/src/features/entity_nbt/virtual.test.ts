import { describe, expect, it } from "vitest";
import { readNbtPath } from "../../command/arguments.ts";
import { StringReader } from "../../command/reader.ts";
import { unsupportedEntityCondition, unsupportedEntityPath, unsupportedEntityWrite } from "./virtual.ts";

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

describe("writes of a dropped item's stack (#1353)", () => {
  it("accepts whole values and parts whose old value the runtime reads", () => {
    for (const text of ["Item", "Item.id", "Item.count", "Item.components", 'Item.components."minecraft:custom_data".a[0]', 'Item.components."minecraft:lore"[1]', 'Item.components."minecraft:enchantments"']) {
      expect(unsupportedEntityWrite(path(text)), text).toBeUndefined();
    }
    for (const text of ["Item", 'Item.components."minecraft:custom_name"', 'Item.components."minecraft:lore"[0]', 'Item.components."minecraft:custom_data".a']) {
      expect(unsupportedEntityWrite(path(text), true), text).toBeUndefined();
    }
  });

  it("rejects what the runtime would lose or cannot see", () => {
    expect(unsupportedEntityWrite(path("Item.tag.a"))).toBe("writable fields of a dropped item's stack are id, count and components");
    expect(unsupportedEntityWrite(path('Item.components."minecraft:enchantments".sharpness'))).toBe("item component minecraft:enchantments cannot be edited in part");
    expect(unsupportedEntityWrite(path('Item.components."minecraft:enchantments"'), true)).toBe("item component minecraft:enchantments cannot be removed from a dropped item");
    expect(unsupportedEntityWrite(path("Item.components"), true)).toBe("write Item.components as a value in the command, or copy the whole Item");
    expect(unsupportedEntityWrite(path("Item.components"), false, true)).toBe("write Item.components as a value in the command, or copy the whole Item");
  });
});
