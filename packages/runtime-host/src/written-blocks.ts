import { world, type Block, type Vector3 } from "@minecraft/server";
import type { Position } from "@je2be/core/host";
import { writesBlocks, writtenBounds } from "./block-writes.ts";
import { bookshelfType, invalidateBookshelfAt, invalidateBookshelvesForCommand } from "./bookshelf.ts";
import { forgetContainerLock, trackLockedBlocks } from "./container-locks.ts";
import { forgetPotsForCommand, mayPlacePot, potFreeRun, potType, potsMayBeIn, replacingPot, watchPotsForCommand } from "./decorated-pot.ts";
import { fallableWriteRun, followFallable, followFallableAt, followFallableWrite } from "./falling-origins.ts";
import { attempt } from "./host-result.ts";
import { forgetLoadBlock, trackLoadBlocks } from "./load-blocks.ts";
import { forgetFacing, rememberStructure } from "./remembered-blocks.ts";
import { forgetSavedLoot, trackSavedLoot } from "./saved-loot.ts";
import { forgetSignClicks, trackSignClicks } from "./sign-clicks.ts";

// What the pack knows about single blocks and must follow or forget when something writes them (#1199). Every way to write
// a block goes through one of these three functions; data kept per position is added here only.

/**
 * Plain `setblock`, `fill` and `clone` lines follow each other from here on, or no longer do (#1692). Nothing but these
 * lines reads or changes the world in between, so what follows the blocks may look once for all of them.
 */
export function blockWriteRun(open: boolean): void {
  potFreeRun(open);
  fallableWriteRun(open);
}

/** For a delegated command. Call the result right after it, with whether it may have written anything. */
export function trackBlockWrite(dimension: string, origin: Position | undefined, command: string): ((applied: boolean) => void) | undefined {
  if (!writesBlocks(command)) return;
  const settlePots = watchPotsForCommand(dimension, origin, command), places = mayPlacePot(dimension, origin, command);
  const kept = [trackLockedBlocks, trackSignClicks, trackSavedLoot].map(track => track(dimension, origin, command));
  const settleLoads = trackLoadBlocks(dimension, origin, command);
  return applied => {
    settlePots?.();
    forgetPotsForCommand(dimension, origin, command);
    if (places) potsMayBeIn(dimension, writtenBounds(origin, command));
    if (!applied) return;
    for (const settle of kept) settle?.();
    rememberStructure(dimension, origin, command);
    invalidateBookshelvesForCommand(dimension, origin, command);
    followFallableWrite(dimension, origin, command);
    // Last, because it can place a template over the same blocks.
    if (settleLoads) { settleLoads(); potsMayBeIn(dimension, undefined); }
  };
}

/** For a write of one block through the script API or a command of the host. The write keeps its own new data, such as a lock. */
export function writingBlock<T>(dimension: string, at: Position, mode: string, write: () => T): T {
  const [x, y, z] = at, command = `setblock ${at.join(" ")} block`;
  const settles = [trackLockedBlocks, trackSignClicks, trackSavedLoot, trackLoadBlocks].map(track => track(dimension, undefined, command));
  try { return replacingPot(dimension, at, mode, write); } finally {
    forgetPotsForCommand(dimension, undefined, command);
    forgetFacing(dimension, {x, y, z});
    const type = attempt(() => world.getDimension(dimension).getBlock({x, y, z})?.typeId);
    if (type.ok && type.value !== undefined && type.value !== bookshelfType) invalidateBookshelfAt(dimension, {x, y, z});
    for (const settle of settles) settle?.();
    // The type of a block that is not loaded is not known, and a LOAD structure block can have placed others.
    if (!type.ok || type.value === undefined || type.value === potType || settles[3]) potsMayBeIn(dimension, undefined);
    followFallableAt(dimension, at);
  }
}

function forgetBlock(dimension: string, at: Vector3): void {
  for (const forget of [forgetContainerLock, forgetSignClicks, forgetSavedLoot, forgetLoadBlock, forgetFacing, invalidateBookshelfAt, followFallable]) forget(dimension, at);
  forgetPotsForCommand(dimension, undefined, `setblock ${at.x} ${at.y} ${at.z} block`);
}

/** For blocks that players and explosions change. */
export function trackBlockEvents(): void {
  const changed = ({block}: {block: Block}) => forgetBlock(block.dimension.id, block.location);
  world.afterEvents.playerBreakBlock.subscribe(changed);
  world.afterEvents.playerPlaceBlock.subscribe(changed);
  world.afterEvents.blockExplode.subscribe(changed);
}
