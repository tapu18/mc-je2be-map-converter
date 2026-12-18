import { MappingLookup, nbt, parseSnbt, type MappingTables, type NbtCompound, type RewriteContext } from "@je2be/core";
import { expect, it } from "vitest";
import { containerLocksInChunk } from "./container-locks.ts";

const chunk = (blockEntity: string, dataVersion: number) => nbt.compound({DataVersion: nbt.int(dataVersion), block_entities: nbt.list("compound", [parseSnbt(blockEntity) as NbtCompound])});
const ctx = {mappings: new MappingLookup({schemaVersion: 1, blocks: [], items: []} as unknown as MappingTables)} as RewriteContext;
const reasons = (blockEntity: string, dataVersion = 5023, context: RewriteContext | undefined = ctx) => {
  const {table, issues} = containerLocksInChunk(chunk(blockEntity, dataVersion), "minecraft:overworld", context, undefined);
  expect(table).toEqual([]);
  return issues.map(issue => issue.reason);
};

it("reports each saved lock that is not reproduced (#1031)", () => {
  expect(reasons('{id:"minecraft:barrel",x:1,y:2,z:3,Lock:"a"}', 3953)).toEqual([expect.stringContaining("1.21.1 以前の Lock")]);
  expect(reasons('{id:"minecraft:barrel",x:1,y:2,z:3,lock:{components:{"minecraft:unbreakable":{}}}}')).toEqual(["lock condition: unsupported component minecraft:unbreakable"]);
  expect(reasons('{id:"minecraft:barrel",x:1,y:2,z:3,lock:{count:2}}')).toEqual(["BE のブロックを特定できない"]);
  expect(reasons('{id:"minecraft:barrel",x:1,y:2,z:3,Lock:""}', 3953)).toEqual([]);
  expect(reasons('{id:"minecraft:barrel",x:1,y:2,z:3}')).toEqual([]);
  // Java ignores the key on a block entity that is not a lockable container.
  expect(reasons('{id:"minecraft:ender_chest",x:1,y:2,z:3,lock:{count:2}}')).toEqual([]);
});
