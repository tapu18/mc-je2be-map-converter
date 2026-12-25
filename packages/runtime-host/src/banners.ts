import { ItemStack, world } from "@minecraft/server";
import { bannerOfKey, bannerTablePath, bedrockBanner } from "@je2be/core/host";

// A script makes only black banners, and cannot read the color of one. A loot table of the pack makes the others (#1468).

let made: Map<string, ItemStack> | undefined;

/** A new banner without patterns. */
export function bannerStack(javaId: string): ItemStack {
  if (!made) {
    const loot = world.getLootTableManager(), table = loot.getLootTable(bannerTablePath);
    const stacks = table && loot.generateLootFromTable(table);
    if (!stacks?.length) throw Error("the pack has no loot table for banners");
    made = new Map(stacks.flatMap(stack => { const id = bannerId(stack); return id === undefined ? [] : [[id, stack] as const]; }));
  }
  const stack = made.get(javaId);
  if (!stack) throw Error(`Bedrock made no ${javaId}`);
  return stack.clone();
}

/** The Java ID of a banner, or undefined for another item. */
export const bannerId = (stack: ItemStack): string | undefined => stack.typeId === bedrockBanner ? bannerOfKey(stack.localizationKey) : undefined;
