import type { LootTable } from "../loot/table.ts";
import type { TriggerItem } from "./triggers.ts";

// Bedrock reports no crafting. While a player has a crafting grid open, the stacks that leave the inventory are in the
// grid, and a stack that comes from nowhere is the result of a recipe that the grid can pay (#1633).

/** A shaped or shapeless recipe, in the item IDs the host reads. Each cell lists the items it accepts. */
export interface CraftingRecipe { cells: string[][]; result: {id: string; count: number} }
export interface Craft { recipe: string; /** One stack per cell, as one craft uses it. */ ingredients: TriggerItem[] }
/**
 * A pack recipe whose result has components, which Bedrock recipes cannot give: the runtime adds them to what a player
 * crafted (#1640). Without a table, a recipe for the same item that must be told apart from one of them.
 */
export type RecipeResult = [recipe: string, craft: CraftingRecipe, table?: LootTable];
/** `delta` items appeared (or, negative, disappeared) in what the player carries. */
export interface CarriedChange { item: TriggerItem; delta: number }

type Lot = {item: TriggerItem; left: number};

export class CraftingGrid {
  /** What left the inventory and has not come back, oldest first. */
  #laid: Lot[] = [];

  /** The crafts that explain the changes of one tick, in no particular order between recipes. */
  settle(changes: readonly CarriedChange[], recipes: ReadonlyMap<string, CraftingRecipe>): Craft[] {
    const net = new Map<string, number>();
    for (const {item, delta} of changes) net.set(item.id, (net.get(item.id) ?? 0) + delta);
    for (const {item, delta} of changes) {
      const lost = -(net.get(item.id) ?? 0);
      if (delta >= 0 || lost <= 0) continue;
      const left = Math.min(lost, -delta);
      this.#laid.push({item, left});
      net.set(item.id, left - lost);
    }
    const crafts: Craft[] = [];
    for (const [id, gained] of net) if (gained > 0) {
      // A stack that left before comes back, even when the grid could pay for it: the cursor and the slot of one click can change in different ticks.
      const made = this.#has(id) >= gained ? undefined : this.#craft(id, gained, recipes);
      if (made) crafts.push(...made);
      else this.#giveBack(id, gained);
    }
    return crafts;
  }

  #has(id: string): number {
    return this.#laid.reduce((sum, {item, left}) => item.id === id ? sum + left : sum, 0);
  }

  #craft(id: string, gained: number, recipes: ReadonlyMap<string, CraftingRecipe>): Craft[] | undefined {
    let best: {recipe: string; times: number; paid: string[]; kinds: number} | undefined;
    for (const [recipe, {cells, result}] of recipes) {
      if (result.id !== id || gained % result.count) continue;
      const times = gained / result.count, paid = this.#pay(cells, times), kinds = new Set(paid).size;
      // The grid holds nothing but the recipe, so one that leaves a laid item unused is not the one (#1640).
      if (paid && (!best || kinds > best.kinds)) best = {recipe, times, paid, kinds};
    }
    if (!best) return undefined;
    const {recipe, times} = best, ingredients = best.paid.map(paid => {
      const {item} = [...this.#laid].reverse().find(lot => lot.item.id === paid)!;
      this.#giveBack(paid, times);
      return item;
    });
    return Array.from({length: times}, () => ({recipe, ingredients}));
  }

  /** Every craft of one tick uses the same item in a cell. The latest laid stacks are used first. */
  #pay(cells: readonly string[][], times: number): string[] | undefined {
    const left = new Map<string, number>();
    for (const {item, left: count} of this.#laid) left.set(item.id, (left.get(item.id) ?? 0) + count);
    const recent = [...new Set(this.#laid.map(({item}) => item.id).reverse())];
    const chosen: string[] = [];
    const choose = (cell: number): boolean => cell === cells.length || recent.some(id => {
      if (!cells[cell]!.includes(id) || left.get(id)! < times) return false;
      left.set(id, left.get(id)! - times);
      chosen[cell] = id;
      if (choose(cell + 1)) return true;
      left.set(id, left.get(id)! + times);
      return false;
    });
    return choose(0) ? chosen : undefined;
  }

  #giveBack(id: string, count: number): void {
    for (let i = this.#laid.length - 1; i >= 0 && count > 0; i--) {
      const lot = this.#laid[i]!;
      if (lot.item.id !== id) continue;
      const taken = Math.min(count, lot.left);
      lot.left -= taken;
      count -= taken;
      if (!lot.left) this.#laid.splice(i, 1);
    }
  }
}
