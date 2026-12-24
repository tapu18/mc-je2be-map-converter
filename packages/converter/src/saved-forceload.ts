import { localPathRemover } from "./local-paths.ts";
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

/**
 * Chunks to cover, sorted by dimension, Z and X. Horizontally adjacent chunks therefore have
 * consecutive indexes, so a rectangle is a run of indexes per row.
 */
interface Grid {
  chunks: { dimension: string; pos: ChunkPosition; priority: number }[];
  /** Index of the chunk one row south, or -1. */
  south: Int32Array;
  /** Whether index + 1 is the chunk directly to the east. */
  east: Uint8Array;
  /** For each priority, the number of chunks with that priority before each index. */
  before: Int32Array[];
}

interface Area extends Bounds {
  /** Index of the north-west chunk. */
  start: number;
  width: number;
  depth: number;
}

interface Candidate extends Area {
  /** Existing area this candidate enlarges. */
  replaces?: number;
  score: number;
  added: number;
}

interface Plan {
  areas: Area[];
  taken: Uint8Array;
  /** Covered chunks for each priority. */
  covered: number[];
  scheduled: number;
}

const PRIORITIES = [2, 1, 0] as const;

/**
 * Costs tried for each lower-priority chunk that a rectangle picks up. Low costs save areas and
 * high costs save chunks. Which limit binds depends on the world, so every cost is planned.
 */
const FILLER_COSTS = [0, 0.02, 0.05, 0.1, 0.2, 0.5, 1];

function createGrid(chunks: Grid["chunks"]): Grid {
  chunks.sort((a, b) => a.dimension.localeCompare(b.dimension) || a.pos.z - b.pos.z || a.pos.x - b.pos.x);
  const id = (dimension: string, x: number, z: number) => `${dimension} ${x},${z}`;
  const index = new Map(chunks.map(({dimension, pos}, i) => [id(dimension, pos.x, pos.z), i]));
  const south = new Int32Array(chunks.length);
  const east = new Uint8Array(chunks.length);
  const before = [0, 1, 2].map(() => new Int32Array(chunks.length + 1));
  for (const [i, {dimension, pos, priority}] of chunks.entries()) {
    south[i] = index.get(id(dimension, pos.x, pos.z + 1)) ?? -1;
    east[i] = index.has(id(dimension, pos.x + 1, pos.z)) ? 1 : 0;
    for (const [level, counts] of before.entries()) counts[i + 1] = counts[i]! + (priority === level ? 1 : 0);
  }
  return {chunks, south, east, before};
}

function* rows(grid: Grid, {start, depth}: Area): Generator<number> {
  for (let row = start, i = 0; i < depth; i++, row = grid.south[row]!) yield row;
}

/** Best filled rectangle that adds chunks of the priority, either as a new area or around an existing one. */
function bestCandidate(grid: Grid, plan: Plan, priority: number, fillerCost: number): Candidate | undefined {
  const {chunks, south, east} = grid;
  const before = grid.before[priority]!;
  const budget = SAVED_FORCELOAD_LIMITS.totalChunks - plan.scheduled;
  const usable = new Uint8Array(chunks.length);
  const run = new Int32Array(chunks.length);
  let best: Candidate | undefined;

  const search = (replaces?: number) => {
    const own = replaces === undefined ? undefined : plan.areas[replaces]!;
    for (let i = 0; i < chunks.length; i++) usable[i] = plan.taken[i] ? 0 : 1;
    let ownChunks = 0, ownMatches = 0;
    if (own) {
      ownChunks = own.width * own.depth;
      for (const row of rows(grid, own)) {
        usable.fill(1, row, row + own.width);
        ownMatches += before[row + own.width]! - before[row]!;
      }
    }
    for (let i = chunks.length - 1; i >= 0; i--) run[i] = usable[i] ? 1 + (east[i] ? run[i + 1]! : 0) : 0;
    const limit = Math.min(SAVED_FORCELOAD_LIMITS.areaChunks, budget + ownChunks);
    for (let start = 0; start < chunks.length; start++) {
      const {dimension, pos: min} = chunks[start]!;
      let minWidth = 1, minDepth = 1;
      if (own) {
        if (dimension !== chunks[own.start]!.dimension || min.x > own.min.x || min.z > own.min.z) continue;
        minWidth = own.max.x - min.x + 1;
        minDepth = own.max.z - min.z + 1;
      }
      for (let width = minWidth; width <= run[start]! && width * minDepth <= limit; width++) {
        let matches = -ownMatches;
        for (let row = start, depth = 1; row >= 0 && run[row]! >= width && width * depth <= limit; row = south[row]!, depth++) {
          matches += before[row + width]! - before[row]!;
          if (depth < minDepth || matches <= 0) continue;
          const added = width * depth - ownChunks;
          const score = matches - fillerCost * (added - matches);
          // Enlarged areas are searched first, so they win ties against new areas.
          if (best && (score < best.score || score === best.score && added >= best.added)) continue;
          best = {
            start, width, depth, score, added, min, max: {x: min.x + width - 1, z: min.z + depth - 1},
            ...(replaces === undefined ? {} : {replaces}),
          };
        }
      }
    }
  };

  for (const i of plan.areas.keys()) search(i);
  if (plan.areas.length < SAVED_FORCELOAD_LIMITS.areas) search();
  return best;
}

function planAreas(grid: Grid, fillerCost: number): Plan {
  const plan: Plan = {areas: [], taken: new Uint8Array(grid.chunks.length), covered: [], scheduled: 0};
  for (const priority of PRIORITIES) {
    while (plan.scheduled < SAVED_FORCELOAD_LIMITS.totalChunks) {
      const next = bestCandidate(grid, plan, priority, fillerCost);
      if (!next) break;
      const {start, width, depth, min, max} = next;
      plan.areas[next.replaces ?? plan.areas.length] = {start, width, depth, min, max};
      plan.scheduled += next.added;
      for (const row of rows(grid, next)) plan.taken.fill(1, row, row + width);
    }
  }
  plan.covered = PRIORITIES.map(priority => grid.chunks.filter((chunk, i) => plan.taken[i] && chunk.priority === priority).length);
  return plan;
}

/** Positive when a covers more chunks at the highest priority where the plans differ. */
function compareCoverage(a: Plan, b: Plan): number {
  for (const [i, count] of a.covered.entries()) if (count !== b.covered[i]) return count - b.covered[i]!;
  return 0;
}

export function planSavedForceload(
  chunks: ReadonlyMap<string, ChunkPosition[]>,
  priority: (dimension: string, chunk: ChunkPosition) => 0 | 1 | 2,
): { areas: SavedForceloadArea[]; report: SavedForceloadReport } {
  const report: SavedForceloadReport = { areas: 0, scheduled: 0, omitted: [], errors: [] };
  const targets: Grid["chunks"] = [];
  for (const [dimension, positions] of chunks) {
    if (!positions.length) continue;
    if (!BEDROCK_DIMENSIONS.has(dimension)) {
      report.omitted.push(omitted(dimension, positions, "custom_dimension"));
      continue;
    }
    for (const pos of new Map(positions.map(pos => [key(pos), pos])).values()) {
      targets.push({dimension, pos, priority: priority(dimension, pos)});
    }
  }
  if (!targets.length) return {areas: [], report};
  const grid = createGrid(targets);
  const plan = FILLER_COSTS.map(cost => planAreas(grid, cost)).reduce((best, next) => compareCoverage(next, best) > 0 ? next : best);
  report.areas = plan.areas.length;
  report.scheduled = plan.scheduled;
  const missed = new Map<string, ChunkPosition[]>();
  for (const [i, {dimension, pos}] of grid.chunks.entries()) {
    if (plan.taken[i]) continue;
    const points = missed.get(dimension);
    if (points) points.push(pos);
    else missed.set(dimension, [pos]);
  }
  for (const [dimension, points] of missed) report.omitted.push(omitted(dimension, points, "capacity"));
  const areas = plan.areas.map(({start, min, max}) => ({dimension: BEDROCK_DIMENSIONS.get(grid.chunks[start]!.dimension)!, min, max}));
  return {areas, report};
}

export function collectSavedForceload(source: JavaWorld): ReturnType<typeof planSavedForceload> {
  const errors: SavedForceloadReport["errors"] = [];
  const withoutWorld = localPathRemover([source.dir]);
  const chunks = source.forcedChunks((dimension, file, error) => {
    errors.push({dimension, file: relative(source.dir, file), reason: withoutWorld(String(error))});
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
