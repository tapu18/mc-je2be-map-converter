import { expect, it } from "vitest";
import { currentId, renamedAt } from "./renamed-ids.ts";

it("renames an ID only for the releases that know the old name", () => {
  const versions = ["1.20", "1.20.2", "1.20.3", "1.21.8", "1.21.9", "26.3"];
  expect(versions.map(version => currentId("minecraft:grass", version))).toEqual([...Array(2).fill("minecraft:short_grass"), ...Array(4).fill("minecraft:grass")]);
  expect(versions.map(version => currentId("minecraft:chain", version))).toEqual([...Array(4).fill("minecraft:iron_chain"), ...Array(2).fill("minecraft:chain")]);
  for (const id of ["minecraft:grass_block", "minecraft:short_grass", "test:grass", "grass"]) expect(currentId(id, "1.20.2")).toBe(id);
  expect(renamedAt("minecraft:grass", "1.21.9")).toBe("minecraft:grass");
});
