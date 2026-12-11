import type { PlacedEntity } from "@je2be/core/host";

type Chunk = {x: number; z: number};

const chunkOf = ({pos}: PlacedEntity): Chunk => ({x: Math.floor(pos.x / 16), z: Math.floor(pos.z / 16)});
const MAX_SIDE = 8;

/** Preserve the index order used by older worlds' entity_progress checkpoints. */
export function* restoreBatches(entities: readonly PlacedEntity[]) {
  let start = 0;
  while (start < entities.length) {
    const first = entities[start]!;
    let min = chunkOf(first);
    let max = min;
    let end = start + 1;
    while (end < entities.length) {
      const next = entities[end]!;
      if (next.dimension !== first.dimension) break;
      const {x, z} = chunkOf(next);
      const lower = {x: Math.min(min.x, x), z: Math.min(min.z, z)};
      const upper = {x: Math.max(max.x, x), z: Math.max(max.z, z)};
      if (upper.x - lower.x >= MAX_SIDE || upper.z - lower.z >= MAX_SIDE) break;
      min = lower;
      max = upper;
      end++;
    }
    yield {start, end, dimension: first.dimension, min, max};
    start = end;
  }
}
