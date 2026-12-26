import type { Entity, ItemStack, Player } from "@minecraft/server";
import { rollLoot, type Craft, type CraftingRecipe, type RecipeResult, type RuntimeState } from "@je2be/core/host";
import { entity } from "./advancement-events.ts";
import { arrivalsOf, isCrafting } from "./crafting.ts";
import { writeItemStack } from "./dropped-item.ts";
import { attempt } from "./host-result.ts";
import { buildStack } from "./item-command.ts";
import { storedItemComponents } from "./item-nbt.ts";

// Bedrock recipes cannot give an item with components. The pack's recipe makes the plain item, and the runtime completes it
// as soon as it leaves the cursor, which scripts cannot write (#1640).

let results: readonly RecipeResult[] = [];
let itemIds: ReadonlyMap<string, string> = new Map();
let merged: {from: ReadonlyMap<string, CraftingRecipe>; size: number; recipes: ReadonlyMap<string, CraftingRecipe>} | undefined;
/** Crafted items that are still plain: on the cursor, or back in the grid. */
const owed = new Map<string, {recipe: string; id: string; count: number; /** Nothing held it in the last tick. */ gone?: boolean}[]>();

export function setRecipeResults(recipes: readonly RecipeResult[], ids: ReadonlyMap<string, string>): void {
  results = recipes;
  itemIds = ids;
  merged = undefined;
  owed.clear();
}

/** The recipes to detect. A recipe with a completed result comes before a vanilla one with the same grid. */
export function craftable({advancements: {crafts}}: RuntimeState): ReadonlyMap<string, CraftingRecipe> {
  if (!results.length) return crafts;
  if (merged?.from !== crafts || merged.size !== crafts.size) {
    const recipes = new Map(results.map(([id, craft]) => [id, craft]));
    for (const [id, craft] of crafts) if (!recipes.has(id)) recipes.set(id, craft);
    merged = {from: crafts, size: crafts.size, recipes};
  }
  return merged.recipes;
}

const isPlain = (stack: ItemStack): boolean => stack.nameTag === undefined && !stack.getRawLore().length && !storedItemComponents(stack).value.size;

function complete(state: RuntimeState, player: Player, recipe: string): ItemStack {
  const {position, rotation, dimension} = entity(player), table = results.find(([id]) => id === recipe)![2]!;
  const stacks = rollLoot(state, table, {position, rotation, dimension, anchor: "feet"});
  if (typeof stacks === "string") throw Error(stacks);
  return buildStack(stacks[0]!, id => itemIds.get(id) ?? (() => { throw Error(`no unambiguous Bedrock item mapping for ${id}`); })());
}

/** Give the crafted items that reached a slot or the ground this tick their components. */
export function completeCrafts(state: RuntimeState, player: Player, crafts: readonly Craft[]): void {
  if (!results.length) return;
  const waiting = owed.get(player.id) ?? [];
  for (const {recipe} of crafts) {
    const [, craft, table] = results.find(([id]) => id === recipe) ?? [];
    if (!craft || !table) continue;
    const same = waiting.find(one => one.recipe === recipe);
    if (same) same.count += craft.result.count;
    else waiting.push({recipe, id: craft.result.id, count: craft.result.count});
  }
  if (!waiting.length) return;
  const {slots, drops} = arrivalsOf(player.id);
  for (const one of waiting) {
    const done = attempt(() => {
      const made = complete(state, player, one.recipe);
      for (const [slot, gained] of slots) fillSlot(player, slot, gained, one, made);
      for (const dropped of drops) fillDrop(dropped, one, made, state);
    });
    if (done.ok) continue;
    console.warn(`[je2be] result of recipe ${one.recipe}: ${done.error.message}`);
    one.count = 0;
  }
  // Closing the screen returns what is in the grid. BDS can leave a stack on the cursor until the next screen.
  const crafting = isCrafting(player.id), cursor = crafting ? undefined : player.getComponent("minecraft:cursor_inventory")?.item;
  const left = waiting.filter(one => {
    const held = crafting || cursor?.typeId === one.id && isPlain(cursor), keep = one.count > 0 && (held || !one.gone);
    // The change of a slot can be reported one tick after the cursor is empty.
    one.gone = !held;
    return keep;
  });
  if (left.length) owed.set(player.id, left);
  else owed.delete(player.id);
}

type Waiting = {id: string; count: number};
const copies = (stack: ItemStack, amount: number): ItemStack => { const copy = stack.clone(); copy.amount = amount; return copy; };

function fillSlot(player: Player, slot: number, gained: Map<string, number>, one: Waiting, made: ItemStack): void {
  const container = player.getComponent("minecraft:inventory")!.container, stack = container.getItem(slot);
  if (stack?.typeId !== one.id || !isPlain(stack)) return;
  const amount = Math.min(one.count, gained.get(one.id) ?? 0, stack.amount);
  if (amount <= 0) return;
  one.count -= amount;
  gained.set(one.id, gained.get(one.id)! - amount);
  if (amount === stack.amount) { container.setItem(slot, copies(made, amount)); return; }
  // Bedrock put the result on plain items, which Java would not do.
  stack.amount -= amount;
  container.setItem(slot, stack);
  const overflow = container.addItem(copies(made, amount));
  if (overflow) player.dimension.spawnItem(overflow, player.location);
}

function fillDrop(dropped: Entity, one: Waiting, made: ItemStack, state: RuntimeState): void {
  const stack = dropped.isValid ? dropped.getComponent("minecraft:item")?.itemStack : undefined;
  if (stack?.typeId !== one.id || !isPlain(stack) || stack.amount > one.count) return;
  one.count -= stack.amount;
  writeItemStack(dropped, copies(made, stack.amount), state.scores);
}

/** Forget a player who left. */
export const forgetCrafts = (player: string): void => { owed.delete(player); };
