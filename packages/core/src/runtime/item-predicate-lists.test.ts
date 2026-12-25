import { expect, it } from "vitest";
import { parseSnbt } from "../command/snbt.ts";
import { nbt } from "../nbt/nbt.ts";
import { matchesItem, readItemTest } from "./item-predicate.ts";

// The lengths of lists count since Java 1.20.5 (scenarios/datapack/nbt-list-length, #1480).
it("compares a condition list longer than the item's list as its Java version does", () => {
  const held = {id: "minecraft:stick", count: 1, components: nbt.compound({"minecraft:custom_data": parseSnbt("{l:[{a:1,b:1}]}")})};
  const longer = "{l:[{a:1},{b:1}]}", missing = "{l:[{a:1},{c:1}]}";
  const since = (snbt: string, version: string) => matchesItem(readItemTest({predicates: {"minecraft:custom_data": snbt}}, undefined, version), held);
  expect(matchesItem(readItemTest({nbt: longer}, undefined, "1.20.4"), held)).toBe(true);
  expect(matchesItem(readItemTest({nbt: missing}, undefined, "1.20.4"), held)).toBe(false);
  for (const version of ["1.20.5", "26.3"]) {
    expect(since(longer, version)).toBe(false);
    expect(since("{l:[{a:1}]}", version)).toBe(true);
  }
});
