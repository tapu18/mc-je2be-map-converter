// The `lock` of containers saved in the Java world (#1031). Chunker drops it, so the runtime gets it as a table.
import {
  blockAt, blockEntities, child, containerLockKey, lockFamily, lockRejection, normalizeLock, serializeStorage, textFormatFor,
  type BlockDefaults, type ContainerLock, type ContainerLockTable, type NbtCompound, type NbtTag, type RewriteContext,
} from "@je2be/core";

/** A lock that the output world does not have, so the container opens for everyone. */
export interface ContainerLockIssue {
  dimension: string;
  pos: [number, number, number];
  container: string;
  reason: string;
}

/** Java ChestBlock.getConnectedDirection: the left half's partner is clockwise of the facing. */
const clockwise: Record<string, [x: number, z: number]> = {north: [1, 0], east: [0, 1], south: [-1, 0], west: [0, -1]};
const num = (tag: NbtTag | undefined): number => tag && typeof tag.value === "number" ? tag.value : NaN;

/** Block entities that read `lock`, and `Lock` before Java 1.21.2 (poc/container-lock/results.java.json). */
const lockable = /^minecraft:(?:chest|trapped_chest|copper_chest|barrel|hopper|dispenser|dropper|furnace|blast_furnace|smoker|brewing_stand|shulker_box|crafter|beacon)$/;

export function containerLocksInChunk(chunk: NbtCompound, dimension: string, ctx: RewriteContext | undefined, worldDataVersion: number | undefined, defaults?: BlockDefaults): {table: ContainerLockTable; issues: ContainerLockIssue[]} {
  const table: ContainerLockTable = [], issues: ContainerLockIssue[] = [];
  const version = num(child(chunk, "DataVersion"));
  const json = textFormatFor(Number.isFinite(version) ? version : worldDataVersion) === "json";
  for (const be of blockEntities(chunk)) {
    const id = child(be, "id"), old = child(be, "Lock"), lock = normalizeLock(child(be, "lock"), json);
    if (id?.type !== "string" || !lockable.test(id.value)) continue;
    const pos: [number, number, number] = [num(child(be, "x")), num(child(be, "y")), num(child(be, "z"))];
    const skip = (reason: string) => { issues.push({dimension, pos, container: id.value, reason}); };
    if (!lock) {
      if (old?.type === "string" && old.value) skip("1.21.1 以前の Lock（アイテムの名前）は未対応");
      continue;
    }
    if (!ctx) { skip("ワールドの版の文法がない"); continue; }
    const rejected = lockRejection(lock, json, ctx.mappings);
    if (rejected) { skip(rejected); continue; }
    const state = blockAt(chunk, ...pos, defaults);
    const mapped = state && ctx.mappings.block(state.name, state.properties);
    if (mapped?.status !== "mapped") { skip("BE のブロックを特定できない"); continue; }
    const {type, facing} = state!.properties ?? {};
    const [dx, dz] = clockwise[facing ?? ""] ?? [0, 0], sign = type === "left" ? 1 : type === "right" ? -1 : 0;
    const entry: ContainerLock = {
      id: lockFamily(mapped.target.id), lock: serializeStorage(lock), ...(json && {json}),
      ...(sign && {partner: [pos[0] + sign * dx, pos[1], pos[2] + sign * dz] as [number, number, number]}),
    };
    table.push([containerLockKey(dimension, pos), entry]);
  }
  return {table, issues};
}
