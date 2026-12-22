import { BlockPermutation, world, type Vector3 } from "@minecraft/server";
import { attempt, fail, ok, type HostResult } from "./host-result.ts";
import { invalidateBookshelfAt, invalidateBookshelvesForCommand } from "./bookshelf.ts";
import { trackLockedBlocks } from "./container-locks.ts";
import { replacingPot, watchPotsForCommand } from "./decorated-pot.ts";
import { trackLoadBlocks } from "./load-blocks.ts";

// ワールドを直接読み書きする最小の操作（#634 で host.ts から分割）。

export type Property = boolean | number | string | Vector3;
export type BlockState = { type: string; states: Record<string, boolean | number | string> };

/** Candidate enumeration only covers loaded entities; consumers must not treat it as complete. */
export function candidates(dimension: string): HostResult<{ ids: string[]; complete: false }> {
  return attempt(() => ({ ids: world.getDimension(dimension).getEntities().map(entity => entity.id), complete: false as const }));
}
export function entity(id: string): HostResult<{ id: string; type: string; location: Vector3 }> {
  const result = attempt(() => {
    const found = world.getEntity(id);
    return found ? { id: found.id, type: found.typeId, location: found.location } : undefined;
  });
  return result.ok && !result.value ? fail("absent", `entity ${id} not found`) : result as HostResult<{ id: string; type: string; location: Vector3 }>;
}
export function readBlock(dimension: string, position: Vector3): HostResult<BlockState> {
  const result = attempt(() => {
    const block = world.getDimension(dimension).getBlock(position);
    return block ? { type: block.typeId, states: block.permutation.getAllStates() } : undefined;
  });
  return result.ok && !result.value ? fail("unloaded", "block is not loaded") : result as HostResult<BlockState>;
}
export function writeBlock(dimension: string, position: Vector3, state: BlockState): HostResult<void> {
  const result = attempt(() => {
    const block = world.getDimension(dimension).getBlock(position);
    if (!block) return false;
    const {x, y, z} = block.location, permutation = BlockPermutation.resolve(state.type, state.states);
    replacingPot(dimension, [x, y, z], "replace", () => block.setPermutation(permutation));
    invalidateBookshelfAt(block.dimension.id, block.location);
    return true;
  });
  return !result.ok ? result : result.value ? ok(undefined) : fail("unloaded", "block is not loaded");
}
/** A caller must explicitly identify commands whose effect can be observed synchronously. */
export function nativeCommand(dimension: string, command: string, completion: "synchronous" | "deferred"): HostResult<{ status: "known"; successCount: number } | { status: "unknown" }> {
  const settleLocks = trackLockedBlocks(dimension, undefined, command);
  const settleLoads = trackLoadBlocks(dimension, undefined, command);
  const settlePots = watchPotsForCommand(dimension, undefined, command);
  const result = runNative(() => world.getDimension(dimension), command, completion);
  settlePots?.();
  settleLocks?.();
  if (result.ok && (result.value.status === "unknown" || result.value.successCount > 0)) {
    invalidateBookshelvesForCommand(dimension, undefined, command);
  }
  settleLoads?.();
  return result;
}
export function runNative(source: () => { runCommand(command: string): {successCount: number} }, command: string, completion: "synchronous" | "deferred") {
  return attempt(() => {
    const result = source().runCommand(command);
    return completion === "synchronous" ? { status: "known" as const, successCount: result.successCount } : { status: "unknown" as const };
  });
}

export function readProperty(key: string): HostResult<Property | undefined> { return attempt(() => world.getDynamicProperty(key)); }
export function writeProperty(key: string, value?: Property): HostResult<void> { return attempt(() => world.setDynamicProperty(key, value)); }
