import { world, GameMode, type Player } from "@minecraft/server";
import { countsWithTool, eventCriterion, minedJavaBlock, type EventCriterion, type MinedBlockTable } from "@je2be/core/host";
import { countedDeath, DEATH_CRITERIA } from "./command-events.ts";
import type { RuntimeSession } from "./host.ts";
import type { StartupQueue } from "./startup-queue.ts";

export function registerScoreCriteria(session: () => RuntimeSession | undefined, startup: StartupQueue, minedBlocks: MinedBlockTable = []): void {
  const mined = new Map(minedBlocks);
  // Bedrock reports these events before the tick's command blocks, but in Java the next tick tag reads them first (#1425, #1485).
  const queue = (holder: string, criteria: readonly EventCriterion[]) => {
    const runtime = session();
    if (runtime) runtime.queueScoreEvent(holder, criteria);
    else startup.defer(() => session()?.queueScoreEvent(holder, criteria));
  };
  world.afterEvents.entityDie.subscribe(({deadEntity}) => {
    // The command that killed the player has counted the death (#1485).
    if (deadEntity.typeId === "minecraft:player" && !countedDeath(deadEntity.id)) queue((deadEntity as Player).name, DEATH_CRITERIA);
  });
  world.afterEvents.playerLeave.subscribe(({playerName}) => {
    queue(playerName, ["minecraft.custom:minecraft.leave_game"]);
  });
  world.afterEvents.itemUse.subscribe(({source, itemStack}) => {
    if (itemStack.typeId === "minecraft:carrot_on_a_stick") {
      queue(source.name, ["minecraft.used:minecraft.carrot_on_a_stick"]);
    } else if (itemStack.typeId === "minecraft:warped_fungus_on_a_stick") {
      queue(source.name, ["minecraft.used:minecraft.warped_fungus_on_a_stick"]);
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
