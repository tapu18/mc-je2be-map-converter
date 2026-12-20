import { nativeCommandLines } from "@je2be/core/host";
import { BlockPermutation, BlockVolume, world, type BlockFilter } from "@minecraft/server";
import type { Bounds } from "./block-writes.ts";
import { volume } from "./fill-split.ts";
import { attempt } from "./host-result.ts";

// Java's result of `fill` (#1085, #1016). BDS reports successCount 1 however many blocks a fill changes.

type State = {id: string; states: Record<string, string | number | boolean>};
type Fill = {placed: State; mode: "replace" | "keep" | "destroy"; filters?: State[]};
const form = /^fill (?:\S+ ){6}(\S+)(?: \[(.*?)\])?(?: (replace|keep|destroy)(?: (\S+)(?: \[(.*)\])?)?)?$/;
/** Placed `flowing_*` fluids read back with the still ID (#340). */
const visible = (id: string) => (id.includes(":") ? id : `minecraft:${id}`).replace(/^minecraft:flowing_(water|lava)$/, "minecraft:$1");
const readState = (id: string, states = ""): State => ({id: visible(id), states: JSON.parse(`{${states.replaceAll('"=', '":')}}`) as State["states"]});

/** The placed state, the mode and the filters of the BE commands that one Java `fill` became. */
export function filledStates(command: string): Fill | undefined {
  const parts = nativeCommandLines(command).map(line => form.exec(line));
  if (!parts.every(part => part !== null)) return;
  const [, id, states, mode = "replace"] = parts[0]!;
  const filters = parts.flatMap(part => part[4] ? [readState(part[4], part[5])] : []);
  return {placed: readState(id!, states), mode: mode as Fill["mode"], ...(filters.length && {filters})};
}

/**
 * Count, before the fill, the blocks it will change in these boxes, each within Bedrock's limit. Undefined when the
 * volume cannot be read; the fill then fails too.
 */
export function countFill(dimension: string, boxes: readonly Bounds[], command: string): number | undefined {
  const fill = filledStates(command);
  if (!fill) return;
  const {placed, mode, filters} = fill;
  // Java breaks every block that is not air and places it again, so it also counts those with the placed state.
  if (mode === "destroy" && placed.id !== "minecraft:air") return boxes.reduce((sum, box) => sum + volume(box), 0);
  const result = attempt(() => {
    const target = world.getDimension(dimension);
    const include = filters?.map(filter => filter.id) ?? (mode === "keep" ? ["minecraft:air"] : undefined);
    // Java does not count a block that already has the placed state.
    const filter: BlockFilter = {excludePermutations: [BlockPermutation.resolve(placed.id, placed.states)], ...(include && {includeTypes: [...new Set(include)]})};
    let count = 0;
    for (const {from, to} of boxes) {
      const [x, y, z] = from, [x2, y2, z2] = to;
      const found = target.getBlocks(new BlockVolume({x, y, z}, {x: x2, y: y2, z: z2}), filter);
      if (!filters?.some(filter => Object.keys(filter.states).length)) { count += found.getCapacity(); continue; }
      for (const location of found.getBlockLocationIterator()) {
        const block = target.getBlock(location);
        if (block && filters.some(filter => block.matches(filter.id, filter.states))) count++;
      }
    }
    return count;
  });
  return result.ok ? result.value : undefined;
}
