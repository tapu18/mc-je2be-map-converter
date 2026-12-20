import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  loaded: new Set<number>(), empty: 27, container: true, listeners: [] as ((event: unknown) => void)[], operations: [] as {kind: string; position: number[]}[],
}));
vi.mock("@minecraft/server", () => {
  const signal = {subscribe: (listener: (event: unknown) => void) => { fake.listeners.push(listener); }};
  return {world: {
    beforeEvents: {playerInteractWithBlock: signal, playerBreakBlock: signal},
    getDimension: () => ({getBlock: ({x}: {x: number}) => fake.loaded.has(x) ? {getComponent: () => fake.container ? {container: {size: 27, emptySlotsCount: fake.empty}} : undefined} : undefined}),
  }};
});
vi.mock("./native.ts", () => ({bedrockDimension: (id: string) => id.replace("minecraft:", "")}));
import type { RuntimeState } from "@je2be/core/host";
import { fillSavedLoot, registerSavedLoot, releaseSavedLoot, setSavedLoot } from "./saved-loot.ts";

const state = {
  lootTables: new Map([["p:stone", {pools: [{rolls: 1, entries: [{kind: "item", id: "minecraft:stone"}]}]}]]),
  host: {itemCommand: (operation: {kind: string; position: number[]}) => { fake.operations.push(operation); return {success: true, result: 1}; }},
} as unknown as RuntimeState;
const key = (x: number) => `minecraft:overworld ${x} 2 3`;
const saved: string[] = [];
const use = (xs: number[], filled: string[] = []) => setSavedLoot(xs.map(x => [key(x), "p:stone"]), filled, id => { saved.push(id); });
const cancelled = (x: number) => {
  const event = {block: {dimension: {id: "minecraft:overworld"}, location: {x, y: 2, z: 3}}, cancel: false};
  for (const listener of fake.listeners) listener(event);
  return event.cancel;
};
beforeEach(() => {
  Object.assign(fake, {loaded: new Set(), empty: 27, container: true, listeners: [], operations: []});
  saved.length = 0;
});

it("fills each saved container once, when its chunk is loaded (#1132)", () => {
  registerSavedLoot();
  use([1, 2, 3], [key(3)]);
  fake.loaded.add(1).add(3);
  expect([1, 2, 3].map(cancelled)).toEqual([true, true, false]);
  fillSavedLoot(state);
  expect(fake.operations).toMatchObject([{kind: "lootFill", position: [1, 2, 3]}]);
  expect(saved).toEqual(["je2be:saved_loot:" + key(1)]);
  expect([1, 2].map(cancelled)).toEqual([false, true]);
  fake.loaded.add(2);
  fillSavedLoot(state);
  fillSavedLoot(state);
  expect(fake.operations.map(({position}) => position[0])).toEqual([1, 2]);
});

it("keeps what got into the container before, and skips a replaced block", () => {
  fake.loaded.add(1).add(2);
  fake.empty = 26;
  use([1]);
  fillSavedLoot(state);
  expect(fake.operations.map(({kind}) => kind)).toEqual(["lootInsert"]);
  fake.container = false;
  use([2]);
  fillSavedLoot(state);
  expect(fake.operations).toHaveLength(1);
  expect(saved).toHaveLength(2);
});

it("does not hold containers back after the runtime stopped", () => {
  registerSavedLoot();
  use([1]);
  releaseSavedLoot();
  expect(cancelled(1)).toBe(false);
});
