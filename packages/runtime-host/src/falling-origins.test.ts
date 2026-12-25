import { beforeEach, expect, it, vi } from "vitest";

type At = {x: number; y: number; z: number};
const {fake, event} = vi.hoisted(() => {
  const fake = {ceiling: 320, blocks: new Map<string, string>(), handlers: {} as Record<string, (event: never) => void>, run: [] as (() => void)[]};
  return {fake, event: (name: string) => ({subscribe: (handler: (event: never) => void) => { fake.handlers[name] = handler; }})};
});
vi.mock("@minecraft/server", () => ({
  system: {run: (callback: () => void) => fake.run.push(callback)},
  world: {
    getDimension: () => ({
      getBlock: ({x, y, z}: At) => ({typeId: fake.blocks.get(`${x} ${y} ${z}`) ?? "minecraft:air"}),
    }),
    structureManager: {get: () => undefined},
    afterEvents: {entitySpawn: event("spawn"), entityLoad: event("load")}, beforeEvents: {entityRemove: event("remove")},
  },
}));
vi.mock("./remembered-blocks.ts", () => ({find: (_: string, {from, to}: {from: number[]; to: number[]}, types: string[]) => {
  if (to[1]! >= fake.ceiling) throw Error("outside the world");
  return [...fake.blocks].flatMap(([key, type]) => {
  const at = key.split(" ").map(Number);
  return types.includes(type) && at.every((n, axis) => n >= from[axis]! && n <= to[axis]!) ? [at] : [];
  });
}}));
import type { Entity } from "@minecraft/server";
import { followFallable, followFallableWrite, followFallingBlocks, readNaturalFall, trackNaturalFalls } from "./falling-origins.ts";

let next = 0;
/** The entity of a block that starts to fall: Bedrock has already removed the block. */
const falling = (x: number, y: number, z: number, saved?: string) => {
  fake.blocks.delete(`${x} ${y} ${z}`);
  const properties = new Map<string, unknown>(saved ? [["je2be:fallen_from", saved]] : []);
  return {id: `f${next++}`, isValid: true, typeId: "minecraft:falling_block", location: {x: x + 0.5, y: y - 0.03, z: z + 0.5}, dimension: {id: "minecraft:overworld"},
    getDynamicProperty: (key: string) => properties.get(key), setDynamicProperty: (key: string, value: unknown) => properties.set(key, value)} as unknown as Entity;
};
const send = (name: string, value: object) => fake.handlers[name]!(value as never);
const read = (entity: Entity) => { send("spawn", {entity}); return readNaturalFall(entity)?.id; };
const write = (command: string) => followFallableWrite("overworld", undefined, command);
trackNaturalFalls(() => false);
beforeEach(() => { fake.blocks.clear(); fake.run.length = 0; followFallingBlocks(true); });

it("knows a block that a command placed, also before the spawn event", () => {
  fake.blocks.set("1 5 1", "minecraft:sand");
  write("setblock 1 5 1 sand");
  expect(readNaturalFall(falling(1, 5, 1))?.id).toBe("minecraft:sand");
  expect(read(falling(2, 5, 1))).toBeUndefined();
});
it("knows the column that loses its support", () => {
  fake.blocks.set("1 5 1", "minecraft:sand").set("1 6 1", "minecraft:red_sand").set("2 5 1", "minecraft:gravel").set("2 6 1", "minecraft:anvil");
  write("setblock 1 4 1 air");
  write("fill 2 4 1 3 4 1 air");
  expect([read(falling(1, 5, 1)), read(falling(1, 6, 1)), read(falling(2, 5, 1))]).toEqual(["minecraft:sand", "minecraft:red_sand", "minecraft:gravel"]);
  const anvil = falling(2, 6, 1);
  send("spawn", {entity: anvil});
  expect(readNaturalFall(anvil)).toEqual({id: "minecraft:anvil", partial: true});
});
it("forgets a block that something else replaced", () => {
  fake.blocks.set("1 5 1", "minecraft:sand").set("2 5 1", "minecraft:sand");
  write("fill 1 5 1 2 5 1 sand");
  fake.blocks.delete("1 5 1");
  followFallable("overworld", {x: 1, y: 5, z: 1});
  fake.blocks.delete("2 5 1");
  write("fill 1 5 1 2 5 1 air");
  expect([read(falling(1, 5, 1)), read(falling(2, 5, 1))]).toEqual([undefined, undefined]);
});
it("follows a write in the top layer of the world, which has nothing above to ask for", () => {
  fake.blocks.set("1 319 1", "minecraft:sand");
  write("fill 1 319 1 2 319 1 sand");
  expect(read(falling(1, 319, 1))).toBe("minecraft:sand");
});
it("forgets only the written box, however many blocks it knows", () => {
  fake.blocks.set("9 5 9", "minecraft:sand").set("1 5 1", "minecraft:gravel");
  write("setblock 9 5 9 sand");
  write("setblock 1 5 1 gravel");
  fake.blocks.delete("1 5 1");
  write("fill 0 4 0 3 6 3 air");
  expect([read(falling(1, 5, 1)), read(falling(9, 5, 9))]).toEqual([undefined, "minecraft:sand"]);
});
it("follows a block that landed, and keeps the block of a falling one through a restart", () => {
  const entity = falling(1, 5, 1, "minecraft:sand");
  send("load", {entity});
  expect(readNaturalFall(entity)?.id).toBe("minecraft:sand");
  send("remove", {removedEntity: entity});
  fake.blocks.set("1 5 1", "minecraft:sand");
  for (const callback of fake.run) callback();
  expect(read(falling(1, 5, 1))).toBe("minecraft:sand");
});
it("does nothing in a world without such a condition", () => {
  followFallingBlocks(false);
  fake.blocks.set("1 5 1", "minecraft:sand");
  write("setblock 1 5 1 sand");
  expect(read(falling(1, 5, 1))).toBeUndefined();
});
