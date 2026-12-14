import { world, GameMode, type Player } from "@minecraft/server";
import { eventCriterion, type EventCriterion } from "@je2be/core/host";
import type { RuntimeSession } from "./host.ts";
import type { StartupQueue } from "./startup-queue.ts";

const ironOreTools = new Set(["stone", "copper", "iron", "diamond", "netherite"].map(tier => `minecraft:${tier}_pickaxe`));

export function registerScoreCriteria(session: () => RuntimeSession | undefined, startup: StartupQueue): void {
  const record = (holder: string, criteria: readonly EventCriterion[]) => {
    const runtime = session();
    if (runtime) runtime.recordScoreEvent(holder, criteria);
    else startup.defer(() => session()?.recordScoreEvent(holder, criteria));
  };
  world.afterEvents.entityDie.subscribe(({deadEntity}) => {
    if (deadEntity.typeId === "minecraft:player") {
      record((deadEntity as Player).name, ["deathCount", "minecraft.custom:minecraft.deaths"]);
    }
  });
  world.afterEvents.playerLeave.subscribe(({playerName}) => {
    record(playerName, ["minecraft.custom:minecraft.leave_game"]);
  });
  world.afterEvents.itemUse.subscribe(({source, itemStack}) => {
    if (itemStack.typeId === "minecraft:carrot_on_a_stick") {
      record(source.name, ["minecraft.used:minecraft.carrot_on_a_stick"]);
    } else if (itemStack.typeId === "minecraft:warped_fungus_on_a_stick") {
      record(source.name, ["minecraft.used:minecraft.warped_fungus_on_a_stick"]);
    }
  });
  world.afterEvents.playerBreakBlock.subscribe(({player, brokenBlockPermutation, itemStackBeforeBreak}) => {
    const mode = player.getGameMode();
    if (mode !== GameMode.Survival && mode !== GameMode.Adventure) return;
    const type = brokenBlockPermutation.type.id;
    const tool = itemStackBeforeBreak?.typeId;
    const criteria: EventCriterion[] = [];
    if (tool === "minecraft:iron_pickaxe") criteria.push("minecraft.used:minecraft.iron_pickaxe");
    if (tool === "minecraft:stone_pickaxe") criteria.push("minecraft.used:minecraft.stone_pickaxe");
    // Java records tool use regardless of whether the tool can harvest the block.
    if (type.startsWith("minecraft:") && (type !== "minecraft:iron_ore" || ironOreTools.has(tool ?? ""))) {
      const mined = eventCriterion(`mined:${type.slice("minecraft:".length)}`);
      if (mined) criteria.push(mined);
    }
    if (criteria.length) record(player.name, criteria);
  });
}
