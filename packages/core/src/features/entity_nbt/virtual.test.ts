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
