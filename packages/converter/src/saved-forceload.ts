import { blockEntities, child, chunkEntities, type SavedForceloadArea } from "@je2be/core";
import { relative } from "node:path";
import { BEDROCK_DIMENSIONS, type ChunkPosition, type JavaWorld } from "./java-world.ts";

export const SAVED_FORCELOAD_LIMITS = { areas: 10, areaChunks: 99, totalChunks: 300 } as const;

interface Bounds {
  min: ChunkPosition;
  max: ChunkPosition;
}

interface OmittedChunks extends Bounds {
  dimension: string;
  reason: "capacity" | "custom_dimension";
  count: number;
}

export interface SavedForceloadReport {
  areas: number;
  scheduled: number;
  omitted: OmittedChunks[];
  errors: { dimension: string; file: string; reason: string }[];
}

const key = ({x, z}: ChunkPosition) => `${x},${z}`;

function omitted(dimension: string, points: ChunkPosition[], reason: OmittedChunks["reason"]): OmittedChunks {
  const min = {...points[0]!};
  const max = {...min};
  for (const {x, z} of points) {
    min.x = Math.min(min.x, x);
    min.z = Math.min(min.z, z);
    max.x = Math.max(max.x, x);
    max.z = Math.max(max.z, z);
  }
  return { dimension, reason, count: points.length, min, max };
}

/** Find the largest filled rectangle containing the seed within the remaining budget. */
function rectangle(seed: ChunkPosition, remaining: Map<string, ChunkPosition>, limit: number): Bounds & { count: number } {
  const has = (x: number, z: number) => remaining.has(key({x, z}));
  // Each span is the intersection of all contiguous rows from the seed to that depth.
  const spans = (direction: number) => {
    const rows: {west: number; east: number}[] = [];
    let west = limit - 1;
    let east = limit - 1;
    for (let distance = 0; distance < limit; distance++) {
      const z = seed.z + distance * direction;
      if (!has(seed.x, z)) break;
      let left = 0, right = 0;
      while (left < west && has(seed.x - left - 1, z)) left++;
      while (right < east && has(seed.x + right + 1, z)) right++;
      west = left;
      east = right;
      rows.push({west, east});
    }
    return rows;
  };
  const north = spans(-1);
  const south = spans(1);
  let best = { min: seed, max: seed, count: 1 };
  for (const [n, top] of north.entries()) {
    for (let s = 0; s < south.length && n + s < limit; s++) {
      const bottom = south[s]!;
      const west = Math.min(top.west, bottom.west);
      const east = Math.min(top.east, bottom.east);
      const depth = n + s + 1;
      const width = Math.min(west + 1 + east, Math.floor(limit / depth));
      const count = width * depth;
      if (count <= best.count) continue;
      const minX = seed.x - Math.min(west, width - 1);
      best = {min: {x: minX, z: seed.z - n}, max: {x: minX + width - 1, z: seed.z + s}, count};
    }
  }
  return best;
}

export function planSavedForceload(
  chunks: ReadonlyMap<string, ChunkPosition[]>,
  priority: (dimension: string, chunk: ChunkPosition) => number,
): { areas: SavedForceloadArea[]; report: SavedForceloadReport } {
  const report: SavedForceloadReport = { areas: 0, scheduled: 0, omitted: [], errors: [] };
  const areas: SavedForceloadArea[] = [];
  const remaining = new Map<string, Map<string, ChunkPosition>>();
  const seeds = [];
  for (const [dimension, positions] of chunks) {
    if (!positions.length) continue;
    if (!BEDROCK_DIMENSIONS.has(dimension)) {
      report.omitted.push(omitted(dimension, positions, "custom_dimension"));
      continue;
    }
    const points = new Map(positions.map(pos => [key(pos), pos]));
    remaining.set(dimension, points);
    for (const pos of points.values()) seeds.push({dimension, pos, priority: priority(dimension, pos)});
  }
  seeds.sort((a, b) => b.priority - a.priority || a.dimension.localeCompare(b.dimension) || a.pos.z - b.pos.z || a.pos.x - b.pos.x);
  for (const {dimension, pos} of seeds) {
    const limit = Math.min(SAVED_FORCELOAD_LIMITS.areaChunks, SAVED_FORCELOAD_LIMITS.totalChunks - report.scheduled);
    if (areas.length === SAVED_FORCELOAD_LIMITS.areas || !limit) break;
    const points = remaining.get(dimension)!;
    if (!points.has(key(pos))) continue;
    const {min, max, count} = rectangle(pos, points, limit);
    areas.push({dimension: BEDROCK_DIMENSIONS.get(dimension)!, min, max});
    report.scheduled += count;
    for (let z = min.z; z <= max.z; z++) for (let x = min.x; x <= max.x; x++) points.delete(key({x, z}));
  }
  report.areas = areas.length;
  for (const [dimension, points] of remaining) {
    if (points.size) report.omitted.push(omitted(dimension, [...points.values()], "capacity"));
  }
  return {areas, report};
}

export function collectSavedForceload(source: JavaWorld): ReturnType<typeof planSavedForceload> {
  const errors: SavedForceloadReport["errors"] = [];
  const chunks = source.forcedChunks((dimension, file, error) => {
    errors.push({dimension, file: relative(source.dir, file), reason: String(error)});
  });
  const plan = planSavedForceload(chunks, (dimension, {x, z}) => {
    const terrain = source.chunk(dimension, x, z);
    if (terrain && blockEntities(terrain).some(entity => {
      const id = child(entity, "id");
      return id?.type === "string" && id.value === "minecraft:command_block";
    })) return 2;
    const entities = source.chunk(dimension, x, z, "entities") ?? terrain;
    return entities && chunkEntities(entities).length ? 1 : 0;
  });
  plan.report.errors = errors;
  return plan;
}
