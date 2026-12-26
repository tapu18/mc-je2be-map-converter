import { beforeEach, expect, it, vi } from "vitest";

// The changes that BDS reported for each way to craft with a protocol client (docs/findings/04-Script-API/1633-recipe-crafted.md),
// replayed in the same order: `slot`, `cursor`, `drop` and `pickup` of one line are one tick.
type Listener = (event: unknown) => void;
const fake = vi.hoisted(() => {
  const listeners = new Map<string, (event: unknown) => void>();
  return {listeners, afterEvents: new Proxy({}, {get: (_, name) => ({subscribe: (listener: (event: unknown) => void) => { listeners.set(String(name), listener); }})})};
});
vi.mock("@minecraft/server", () => ({world: {afterEvents: fake.afterEvents}, system: {}, EquipmentSlot: {}}));
vi.mock("./item-nbt.ts", () => ({predicateComponents: () => undefined}));
import type { Player } from "@minecraft/server";
import type { CraftingRecipe } from "@je2be/core/host";
import { carriedChange, craftingOpen, craftsOf, endCraftingTick, registerCrafting } from "./crafting.ts";

const planks = [["minecraft:oak_planks"], ["minecraft:oak_planks"]];
const recipes = new Map<string, CraftingRecipe>([["minecraft:stick", {cells: planks, result: {id: "minecraft:stick", count: 4}}]]);
const stack = (text: string) => { const [id, amount] = text.split("*"); return text === "-" ? undefined : {typeId: `minecraft:${id}`, amount: Number(amount), maxAmount: 64}; };
let cursor: ReturnType<typeof stack>;
const player = {id: "p", typeId: "minecraft:player", isValid: true, getComponent: () => ({get item() { return cursor; }})} as unknown as Player;
const fire = (name: string, event: unknown) => (fake.listeners.get(name) as Listener)(event);
const list = (...items: unknown[]) => Object.assign(items, {[Symbol.iterator]: undefined});
const steps: Record<string, (...args: string[]) => void> = {
  slot: (before, after) => carriedChange({player, beforeItemStack: stack(before!), itemStack: stack(after!)} as unknown as Parameters<typeof carriedChange>[0]),
  cursor: after => { cursor = stack(after!); },
  // `items` of BDS has no iterator.
  drop: items => fire("entityItemDrop", {entity: player, items: list({isValid: true, getComponent: () => ({itemStack: stack(items!)})})}),
  pickup: items => fire("entityItemPickup", {entity: player, items: list(stack(items!))}),
  open: block => block ? fire("blockContainerOpened", {block: {typeId: `minecraft:${block}`}, openSource: {entity: player}}) : fire("entityContainerOpened", {entity: player, openSource: {entity: player}}),
  close: block => block ? fire("blockContainerClosed", {closeSource: {entity: player}}) : fire("entityContainerClosed", {entity: player}),
};
/** The number of crafts in each tick. */
const play = (...ticks: string[]) => ticks.map(tick => {
  for (const step of tick.split(", ").filter(Boolean)) { const [name, ...args] = step.split(" "); steps[name!]!(...args); }
  const crafts = craftsOf(player, recipes).length;
  endCraftingTick();
  return crafts;
});
beforeEach(() => { cursor = undefined; fake.listeners.clear(); registerCrafting(() => true); });

const lay = ["slot oak_planks*4 oak_planks*3", "slot oak_planks*3 oak_planks*2"];
it("counts a craft once, whether the result goes to the cursor, a slot or the ground", () => {
  expect(play("open crafting_table", ...lay, "cursor stick*4", "cursor -, slot - stick*4", "close crafting_table")).toEqual([0, 0, 0, 1, 0, 0]);
  expect(play("open", ...lay, "slot - stick*4", "close")).toEqual([0, 0, 0, 1, 0]);
  expect(play("open crafting_table", "slot oak_planks*4 oak_planks*2", "slot oak_planks*2 -", "slot - stick*8", "close crafting_table")).toEqual([0, 0, 0, 2, 0]);
  expect(play("open crafting_table", ...lay, "drop stick*4", "close crafting_table")).toEqual([0, 0, 0, 1, 0]);
});

it("reads changes that come before the screen opens or after it closes in the same tick", () => {
  expect(play("slot - stick*4, slot oak_planks*4 oak_planks*2, open crafting_table", "close crafting_table")).toEqual([1, 0]);
  expect(play("open", ...lay, "close, slot - stick*4")).toEqual([0, 0, 0, 1]);
  expect(craftingOpen()).toBe(false);
});

it("counts nothing for items that come back, are picked up or dropped, or move without a grid", () => {
  expect(play("open crafting_table", ...lay, "slot oak_planks*2 oak_planks*4", "slot - stick*4", "close crafting_table")).toEqual([0, 0, 0, 0, 0, 0]);
  expect(play("open", ...lay, "pickup stick*4, slot - stick*4", "slot stick*4 -, drop stick*4", "close")).toEqual([0, 0, 0, 0, 0, 0]);
  expect(play(...lay, "slot - stick*4")).toEqual([0, 0, 0]);
  expect(play("open chest", ...lay, "slot - stick*4", "close chest")).toEqual([0, 0, 0, 0, 0]);
  // The cursor and the slot of one click change in different ticks, while the grid could still pay for another craft.
  expect(play("open crafting_table", "slot oak_planks*4 -", "cursor stick*4", "cursor -", "slot - stick*4", "close crafting_table")).toEqual([0, 0, 1, 0, 0, 0]);
  // What was left in the grid does not pay for the next screen.
  expect(play("open crafting_table", ...lay, "close crafting_table", "open", "slot - stick*4", "close")).toEqual([0, 0, 0, 0, 0, 0, 0]);
});
