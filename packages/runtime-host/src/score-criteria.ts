import { world, GameMode, type Player } from "@minecraft/server";
import { countsWithTool, eventCriterion, minedJavaBlock, type EventCriterion, type MinedBlockTable } from "@je2be/core/host";
import type { RuntimeSession } from "./host.ts";
import type { StartupQueue } from "./startup-queue.ts";

export function registerScoreCriteria(session: () => RuntimeSession | undefined, startup: StartupQueue, minedBlocks: MinedBlockTable = []): void {
  const mined = new Map(minedBlocks);
  const queue = (holder: string, criteria: readonly EventCriterion[]) => {
    const runtime = session();
    if (runtime) runtime.queueScoreEvent(holder, criteria);
    else startup.defer(() => session()?.queueScoreEvent(holder, criteria));
  };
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
    const tool = itemStackBeforeBreak?.typeId;
    const criteria: EventCriterion[] = [];
    // Java records tool use regardless of whether the tool can harvest the block, but the mined block only if it can (#1425).
    if (tool === "minecraft:iron_pickaxe") criteria.push("minecraft.used:minecraft.iron_pickaxe");
    if (tool === "minecraft:stone_pickaxe") criteria.push("minecraft.used:minecraft.stone_pickaxe");
    const block = minedJavaBlock(mined, brokenBlockPermutation.type.id, () => brokenBlockPermutation.getAllStates());
    const criterion = block !== undefined && countsWithTool(block, tool) ? eventCriterion(`mined:${block.slice("minecraft:".length)}`) : undefined;
    if (criterion) criteria.push(criterion);
    if (criteria.length) queue(player.name, criteria);
  });
}
