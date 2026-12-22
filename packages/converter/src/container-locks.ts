// The `lock` of containers saved in the Java world (#1031). Chunker drops it, so the runtime gets it as a table.
import {
  blockAt, blockEntities, child, containerLockKey, lockFamily, lockRejection, normalizeLock, serializeStorage, textFormatFor,
  type BlockDefaults, type ContainerLock, type ContainerLockTable, type MappingLookup, type NbtCompound, type NbtTag, type RewriteContext,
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

/**
 * The lock in the data of one block entity, or why the runtime cannot compare it. `partner` is the offset of the other half of
 * a large chest. `state` is read only for a lock that is kept.
 */
export function savedLock(be: NbtCompound, json: boolean, mappings: MappingLookup | undefined, state: () => {name: string; properties: Record<string, string>} | undefined): ContainerLock | {reason: string} | undefined {
  const id = child(be, "id"), old = child(be, "Lock"), lock = normalizeLock(child(be, "lock"), json);
  if (id?.type !== "string" || !lockable.test(id.value)) return;
  if (!lock) return old?.type === "string" && old.value ? {reason: "1.21.1 以前の Lock（アイテムの名前）は未対応"} : undefined;
  if (!mappings) return {reason: "ワールドの版の文法がない"};
  const rejected = lockRejection(lock, json, mappings);
  if (rejected) return {reason: rejected};
  const block = state(), mapped = block && mappings.block(block.name, block.properties);
  if (mapped?.status !== "mapped") return {reason: "BE のブロックを特定できない"};
  const {type, facing} = block!.properties ?? {};
  const [dx, dz] = clockwise[facing ?? ""] ?? [0, 0], sign = type === "left" ? 1 : type === "right" ? -1 : 0;
  return {
    id: lockFamily(mapped.target.id), lock: serializeStorage(lock), ...(json && {json}),
    ...(sign && {partner: [sign * dx, 0, sign * dz] as [number, number, number]}),
  };
}

export function containerLocksInChunk(chunk: NbtCompound, dimension: string, ctx: RewriteContext | undefined, worldDataVersion: number | undefined, defaults?: BlockDefaults): {table: ContainerLockTable; issues: ContainerLockIssue[]} {
  const table: ContainerLockTable = [], issues: ContainerLockIssue[] = [];
  const version = num(child(chunk, "DataVersion"));
  const json = textFormatFor(Number.isFinite(version) ? version : worldDataVersion) === "json";
  for (const be of blockEntities(chunk)) {
    const pos: [number, number, number] = [num(child(be, "x")), num(child(be, "y")), num(child(be, "z"))];
    const lock = savedLock(be, json, ctx?.mappings, () => blockAt(chunk, ...pos, defaults));
    if (!lock) continue;
    if ("reason" in lock) { issues.push({dimension, pos, container: String(child(be, "id")!.value), reason: lock.reason}); continue; }
    const {partner, ...entry} = lock;
    table.push([containerLockKey(dimension, pos), {...entry, ...(partner && {partner: pos.map((n, i) => n + partner[i]!) as [number, number, number]})}]);
  }
  return {table, issues};
}
