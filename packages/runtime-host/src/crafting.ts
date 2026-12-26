import { world, type Entity, type ItemStack, type Player, type PlayerInventoryItemChangeAfterEvent } from "@minecraft/server";
import { CraftingGrid, type CarriedChange, type Craft, type CraftingRecipe } from "@je2be/core/host";
import { item } from "./advancement-events.ts";

// Bedrock has no crafting event. Every way to craft (3x3 and 2x2 grid, shift click, recipe book, throwing the result
// away) shows as changes of the inventory and the cursor while the screen is open (#1633).

type Screen = {grid: CraftingGrid; cursor: ItemStack | undefined; closed: boolean};
const screens = new Map<string, Screen>();
/** What each player gained and lost since the last tick. It is kept without a screen, because the events of a tick have no fixed order. */
const changes = new Map<string, CarriedChange[]>();
/** Where the items of the last tick went: container slots and dropped items. */
export interface Arrivals { slots: Map<number, Map<string, number>>; drops: Entity[] }
const arrivals = new Map<string, Arrivals>();
export function arrivalsOf(player: string): Arrivals {
  let found = arrivals.get(player);
  if (!found) arrivals.set(player, found = {slots: new Map(), drops: []});
  return found;
}

/** Whether some player has a crafting grid open. */
export const craftingOpen = (): boolean => screens.size > 0;
export const isCrafting = (player: string): boolean => screens.has(player);

function change(player: string, stack: ItemStack | undefined, sign: 1 | -1): void {
  if (!stack) return;
  let list = changes.get(player);
  if (!list) changes.set(player, list = []);
  list.push({item: item(stack)!, delta: sign * stack.amount});
}
/** A change of the inventory that no command made. */
export function carriedChange({player, slot, beforeItemStack, itemStack}: PlayerInventoryItemChangeAfterEvent): void {
  change(player.id, beforeItemStack, -1);
  change(player.id, itemStack, 1);
  const {slots} = arrivalsOf(player.id), gained = slots.get(slot) ?? new Map<string, number>();
  slots.set(slot, gained);
  for (const [stack, sign] of [[beforeItemStack, -1], [itemStack, 1]] as const) if (stack) gained.set(stack.typeId, (gained.get(stack.typeId) ?? 0) + sign * stack.amount);
}

const isPlayer = (e: Entity | undefined): e is Player => e?.typeId === "minecraft:player";

/** `watching`: whether the world has a use for what players craft. */
export function registerCrafting(watching: () => boolean): void {
  const open = (player: Entity | undefined) => {
    if (isPlayer(player) && watching()) screens.set(player.id, {grid: new CraftingGrid(), cursor: undefined, closed: false});
  };
  const close = (player: Entity | undefined) => {
    const screen = player && screens.get(player.id);
    // The changes of its last tick may still follow.
    if (screen) screen.closed = true;
  };
  world.afterEvents.blockContainerOpened.subscribe(({block, openSource}) => { if (block.typeId === "minecraft:crafting_table") open(openSource.entity); });
  world.afterEvents.blockContainerClosed.subscribe(({closeSource}) => close(closeSource.entity));
  // The player's own inventory screen has the 2x2 grid.
  world.afterEvents.entityContainerOpened.subscribe(({entity}) => open(entity));
  world.afterEvents.entityContainerClosed.subscribe(({entity}) => close(entity));
  // A stack from the ground is no result; one thrown out of the screen can be. BDS gives `items` as a list that `for...of` rejects.
  world.afterEvents.entityItemPickup.subscribe(({entity, items}) => { if (isPlayer(entity) && watching()) items.forEach(stack => change(entity.id, stack, -1)); });
  world.afterEvents.entityItemDrop.subscribe(({entity, items}) => {
    if (isPlayer(entity) && watching()) items.forEach(dropped => {
      if (!dropped.isValid) return;
      change(entity.id, dropped.getComponent("minecraft:item")?.itemStack, 1);
      arrivalsOf(entity.id).drops.push(dropped);
    });
  });
  world.afterEvents.playerLeave.subscribe(({playerId}) => { screens.delete(playerId); changes.delete(playerId); arrivals.delete(playerId); });
}

/** What a player crafted since the last tick. */
export function craftsOf(player: Player, recipes: ReadonlyMap<string, CraftingRecipe>): Craft[] {
  const screen = screens.get(player.id);
  if (!screen) return [];
  const cursor = player.getComponent("minecraft:cursor_inventory")?.item;
  change(player.id, screen.cursor, -1);
  change(player.id, cursor, 1);
  screen.cursor = cursor;
  return screen.grid.settle(changes.get(player.id) ?? [], recipes);
}
/** Call after the players of a tick. */
export function endCraftingTick(): void {
  changes.clear();
  arrivals.clear();
  for (const [id, {closed}] of screens) if (closed) screens.delete(id);
}
