import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({crafting: true, arrivals: {slots: new Map<number, Map<string, number>>(), drops: [] as unknown[]}, written: [] as unknown[]}));
vi.mock("@minecraft/server", () => ({}));
vi.mock("./crafting.ts", () => ({isCrafting: () => fake.crafting, arrivalsOf: () => fake.arrivals}));
vi.mock("./advancement-events.ts", () => ({entity: () => ({position: [0, 0, 0], rotation: [0, 0], dimension: "minecraft:overworld"})}));
vi.mock("./dropped-item.ts", () => ({writeItemStack: (_: unknown, stack: unknown) => fake.written.push(String(stack))}));
vi.mock("./item-nbt.ts", () => ({storedItemComponents: ({marked}: {marked: boolean}) => ({value: new Map(marked ? [["mark", 1]] : [])})}));
vi.mock("./item-command.ts", () => ({buildStack: () => stack("seal", 1, true)}));
vi.mock("@je2be/core/host", () => ({rollLoot: () => [{}]}));
import type { Player } from "@minecraft/server";
import type { CraftingRecipe, RecipeResult, RuntimeState } from "@je2be/core/host";
import { completeCrafts, craftable, setRecipeResults } from "./recipe-results.ts";

type Stack = {typeId: string; amount: number; marked: boolean; clone(): Stack; getRawLore(): string[]; toString(): string};
function stack(typeId: string, amount: number, marked = false): Stack {
  return {typeId, amount, marked, clone: () => stack(typeId, 1, marked), getRawLore: () => [], toString() { return `${marked ? "+" : ""}${typeId}*${this.amount}`; }};
}
const craft: CraftingRecipe = {cells: [["wax"]], result: {id: "seal", count: 2}};
const slots: (Stack | undefined)[] = [];
let cursor: Stack | undefined;
const container = {getItem: (slot: number) => slots[slot], setItem: (slot: number, item?: Stack) => { slots[slot] = item; },
  addItem: (item: Stack) => { slots[slots.findIndex(one => !one)] = item; }};
const player = {id: "p", getComponent: (name: string) => name === "minecraft:inventory" ? {container} : {item: cursor}} as unknown as Player;
const state = (crafts = new Map<string, CraftingRecipe>()) => ({advancements: {crafts}, scores: {}}) as unknown as RuntimeState;
/** One tick: how often the seal was made, and what each slot gained. */
function tick(made: number, gained: Record<number, number> = {}, drops: Stack[] = []): string[] {
  fake.arrivals = {slots: new Map(Object.entries(gained).map(([slot, count]) => [Number(slot), new Map([["seal", count]])])),
    drops: drops.map(itemStack => ({isValid: true, getComponent: () => ({itemStack})}))};
  completeCrafts(state(), player, Array.from({length: made}, () => ({recipe: "a:seal", ingredients: []})));
  return slots.map(String);
}
beforeEach(() => {
  slots.splice(0, slots.length, undefined, undefined, undefined);
  cursor = undefined;
  fake.crafting = true;
  fake.written = [];
  setRecipeResults([["a:seal", craft, {pools: []}], ["a:plain", craft]] as RecipeResult[], new Map());
});

it("completes a result in its slot, on the ground, and only as many as were made", () => {
  slots[0] = stack("seal", 4);
  expect(tick(2, {0: 4})[0]).toBe("+seal*4");
  slots[1] = stack("seal", 2);
  expect(tick(0, {1: 2})[1]).toBe("seal*2");
  tick(1, {}, [stack("seal", 2)]);
  expect(fake.written).toEqual(["+seal*2"]);
});

it("takes the result off plain items that it was stacked on", () => {
  slots[0] = stack("seal", 5);
  expect(tick(1, {0: 2})).toEqual(["seal*3", "+seal*2", "undefined"]);
});

it("waits for a result on the cursor, also after the screen closed", () => {
  cursor = stack("seal", 2);
  tick(1);
  fake.crafting = false;
  tick(0);
  tick(0);
  // The slot is reported one tick after the cursor is empty.
  cursor = undefined;
  slots[2] = stack("seal", 2);
  tick(0);
  expect(tick(0, {2: 2})[2]).toBe("+seal*2");
  // Nothing waits any more.
  cursor = stack("seal", 2);
  tick(1);
  cursor = undefined;
  tick(0);
  tick(0);
  slots[1] = stack("seal", 2);
  expect(tick(0, {1: 2})[1]).toBe("seal*2");
});

it("detects its own recipes before those of the advancements", () => {
  const vanilla = {...craft, cells: [["honey"]]};
  expect([...craftable(state(new Map([["minecraft:seal", vanilla], ["a:seal", vanilla]])))]).toEqual([["a:seal", craft], ["a:plain", craft], ["minecraft:seal", vanilla]]);
});
