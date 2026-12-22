import type { Rewrite, RewriteRuntime } from "silkport";
import { GameMode, system, world, type Player } from "@minecraft/server";
import { ActionFormData } from "@minecraft/server-ui";

// 結果にコンポーネントを持つ独自クラフトの代わり（#1044）。覚えたレシピの一覧を出し、選ぶと材料と交換する。
// 解放の状態はタグ、材料の確認と交換は Java の関数（craft-functions.ts が作る）にあり、ここは操作だけを受け持つ。
interface Recipe { tag: string; run: string; label: string; /** 2x2 で作れる */ small: boolean; materials: { item: string; name: string; count: number }[] }
interface Food { item: string; name: string }
const recipes: Recipe[] = [/* RECIPES */];
/** Java で満腹でも食べられる品 */
const foods: Food[] = [/* FOODS */];

const table = "minecraft:crafting_table";
const open = new Set<string>();

const known = (player: Player, small: boolean) => recipes.filter(recipe => player.hasTag(recipe.tag) && (!small || recipe.small));
function owned(player: Player, item: string): number {
  const container = player.getComponent("minecraft:inventory")?.container;
  let count = 0;
  for (let slot = 0; slot < (container?.size ?? 0); slot++) {
    const stack = container!.getItem(slot);
    if (stack?.typeId === item) count += stack.amount;
  }
  return count;
}
const enough = (player: Player, recipe: Recipe) => recipe.materials.every(({ item, count }) => owned(player, item) >= count);

/** `near` は、選んだ時にもまだ作れる場所にいるか */
async function show(runtime: RewriteRuntime, player: Player, small: boolean, near: () => boolean): Promise<void> {
  if (!player.isValid || open.has(player.id)) return;
  const choices = known(player, small);
  if (!choices.length) { player.onScreenDisplay.setActionBar("まだレシピを覚えていない"); return; }
  const form = new ActionFormData().title("クラフト");
  for (const recipe of choices) {
    form.button(`${recipe.label}${enough(player, recipe) ? "" : "（材料不足）"}\n${recipe.materials.map(({ item, name, count }) => `${name} ${owned(player, item)}/${count}`).join("  ")}`);
  }
  const { id } = player;
  open.add(id);
  try {
    const { canceled, selection } = await form.show(player);
    const recipe = canceled || selection === undefined ? undefined : choices[selection];
    if (!recipe || !player.isValid || !near()) return;
    const made = runtime.at({ entity: player, dimension: player.dimension, location: player.location, rotation: player.getRotation() }).runFunction(recipe.run);
    if (!made) player.onScreenDisplay.setActionBar("材料が足りない");
  } finally { open.delete(id); }
}

export default {
  start(runtime) {
    const start = (player: Player, small: boolean, near: () => boolean) => {
      show(runtime, player, small, near).catch((error: unknown) => console.warn(`[craft-list] ${error}`));
    };
    // 作業台の画面は開かせない。パックが消しているバニラのレシピで材料を失わないため。
    world.beforeEvents.playerInteractWithBlock.subscribe(event => {
      const { player, block, itemStack, isFirstEvent } = event;
      if (block.typeId !== table || player.isSneaking && itemStack) return;
      event.cancel = true;
      if (!isFirstEvent) return;
      const { dimension, location: { x, y, z } } = block;
      system.run(() => start(player, false, () => player.dimension.id === dimension.id && dimension.getBlock({ x, y, z })?.typeId === table
        && Math.hypot(player.location.x - x - 0.5, player.location.y - y - 0.5, player.location.z - z - 0.5) <= 8));
    });
    // 2x2 のレシピは、Java では作業台がなくても持ち物の画面で作れる。材料を手に持って使うと一覧を出す。
    world.afterEvents.itemUse.subscribe(({ source, itemStack }) => {
      if (known(source, true).some(recipe => recipe.materials.some(({ item }) => item === itemStack.typeId) && enough(source, recipe))) {
        start(source, true, () => true);
      }
    });
    // パックがバニラのレシピを消している前提。材料を拾って覚えても（実クライアントでは未確認）、持ち物の 2x2 で材料を失わないように忘れさせる。
    const forget = new Set<Player>();
    world.afterEvents.playerInventoryItemChange.subscribe(({ player }) => {
      if (!forget.size) system.run(() => {
        for (const one of forget) if (one.isValid) one.runCommand("recipe take @s *");
        forget.clear();
      });
      forget.add(player);
    });
    // 満腹では食べ始められないので、手に持つ間だけ満腹度を1下げる。
    if (foods.length) system.runInterval(() => {
      for (const player of world.getPlayers()) {
        if (player.getGameMode() === GameMode.Creative) continue;
        const held = player.getComponent("minecraft:inventory")?.container?.getItem(player.selectedSlotIndex);
        if (!held || !foods.some(({ item, name }) => held.typeId === item && held.nameTag?.includes(name))) continue;
        const hunger = player.getComponent("minecraft:player.hunger");
        if (hunger && hunger.currentValue >= hunger.effectiveMax) hunger.setCurrentValue(hunger.effectiveMax - 1);
      }
    }, 5);
  },
} satisfies Rewrite;
