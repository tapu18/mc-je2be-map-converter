import { RESTORE_AREA_SIDE, type PlacedEntity } from "@je2be/core/host";

type Chunk = {x: number; z: number};
export interface RestoreBatch {
  start: number;
  end: number;
  dimension: string;
  min: Chunk;
  max: Chunk;
}

const chunkOf = ({pos}: PlacedEntity): Chunk => ({x: Math.floor(pos.x / 16), z: Math.floor(pos.z / 16)});
export const chunkCount = ({min, max}: {min: Chunk; max: Chunk}) => (max.x - min.x + 1) * (max.z - min.z + 1);

export const sharesChunks = (a: RestoreBatch, b: RestoreBatch) => a.dimension === b.dimension
  && a.min.x <= b.max.x && b.min.x <= a.max.x && a.min.z <= b.max.z && b.min.z <= a.max.z;

/** The longest run from `start` (before `stop`) whose rectangle stays within the side limit and `maxChunks`. */
export function restoreBatch(entities: readonly PlacedEntity[], start: number, stop: number, maxChunks = RESTORE_AREA_SIDE ** 2): RestoreBatch {
  const first = entities[start]!;
  let min = chunkOf(first);
  let max = min;
  let end = start + 1;
  while (end < stop) {
    const next = entities[end]!;
    if (next.dimension !== first.dimension) break;
    const {x, z} = chunkOf(next);
    const lower = {x: Math.min(min.x, x), z: Math.min(min.z, z)};
    const upper = {x: Math.max(max.x, x), z: Math.max(max.z, z)};
    if (upper.x - lower.x >= RESTORE_AREA_SIDE || upper.z - lower.z >= RESTORE_AREA_SIDE) break;
    if (chunkCount({min: lower, max: upper}) > maxChunks) break;
    min = lower;
    max = upper;
    end++;
  }
  return {start, end, dimension: first.dimension, min, max};
}

/** Preserve the index order used by older worlds' entity_progress checkpoints. */
export function* restoreBatches(entities: readonly PlacedEntity[]) {
  for (let start = 0; start < entities.length;) {
    const batch = restoreBatch(entities, start, entities.length);
    yield batch;
    start = batch.end;
  }
}
