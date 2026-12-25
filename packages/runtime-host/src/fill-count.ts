import { nativeCommandLines, sharesId } from "@je2be/core/host";
import { BlockPermutation, BlockTypes, BlockVolume, world, type BlockFilter } from "@minecraft/server";
import type { Bounds } from "./block-writes.ts";
import { volume } from "./fill-split.ts";
import { attempt } from "./host-result.ts";

// Java's result of `fill` (#1085, #1016). BDS reports successCount 1 however many blocks a fill changes.

export type State = {id: string; states: Record<string, string | number | boolean>};
type Fill = {placed: State; mode: "replace" | "keep" | "destroy"; filters?: State[]};
const form = /^fill (?:\S+ ){6}(\S+)(?: \[(.*?)\])?(?: (replace|keep|destroy)(?: (\S+)(?: \[(.*)\])?)?)?$/;
/** Placed `flowing_*` fluids read back with the still ID (#340). */
const visible = (id: string) => (id.includes(":") ? id : `minecraft:${id}`).replace(/^minecraft:flowing_(water|lava)$/, "minecraft:$1");
const readState = (id: string, states = ""): State => ({id: visible(id), states: JSON.parse(`{${states.replaceAll('"=', '":')}}`) as State["states"]});

/** The filter of a BE `clone … filtered`. */
export function clonedFilter(command: string): State | undefined {
  const [, id, states] = /^clone (?:\S+ ){9}filtered \S+ (\S+)(?: \[(.*)\])?$/.exec(command) ?? [];
  return id ? readState(id, states) : undefined;
}

/** The placed state, the mode and the filters of the BE commands that one Java `fill` became. */
export function filledStates(command: string): Fill | undefined {
  const parts = nativeCommandLines(command).map(line => form.exec(line));
  if (!parts.every(part => part !== null)) return;
  const [, id, states, mode = "replace"] = parts[0]!;
  const filters = parts.flatMap(part => part[4] ? [readState(part[4], part[5])] : []);
  return {placed: readState(id!, states), mode: mode as Fill["mode"], ...(filters.length && {filters})};
}

const AIR = "minecraft:air", WATER = "minecraft:water";
let permutations: readonly BlockPermutation[] | undefined;
const aliases = new Map<string, readonly string[]>();
/**
 * The other types that Bedrock's queries take for this one: they shared its ID in old versions (`red_sand` for `sand`,
 * `granite` for `stone`). `fill … replace` tells them apart (#1477). Asking about all 600 types of a broad tag takes seconds.
 */
function aliasesOf(id: string): readonly string[] {
  if (!sharesId(id)) return [];
  let found = aliases.get(id);
  if (!found) {
    permutations ??= BlockTypes.getAll().map(type => BlockPermutation.resolve(type.id));
    found = permutations.filter(permutation => permutation.type.id !== id && permutation.matches(id)).map(permutation => permutation.type.id);
    aliases.set(id, found);
  }
  return found;
}

/**
 * Count, before the fill, the blocks it will change in these boxes, each within Bedrock's limit. Undefined when the
 * volume cannot be read; the fill then fails too.
 *
 * `getBlocks` selects a position when any of its layers passes the whole filter. The second layer holds the water of a
 * waterlogged block, and is air for all other blocks of a 16x16x16 section that has had one. A section that never held a
 * block returns nothing, not even its air. So air is never asked for: it is what the blocks leave of the volume (#1477).
 */
export function countFill(dimension: string, boxes: readonly Bounds[], command: string): number | undefined {
  const fill = filledStates(command);
  if (!fill) return;
  const {placed, mode, filters} = fill;
  // Java breaks every block that is not air and places it again, so it also counts those with the placed state.
  if (mode === "destroy" && placed.id !== AIR) return boxes.reduce((sum, box) => sum + volume(box), 0);
  const result = attempt(() => {
    const target = world.getDimension(dimension);
    // Java does not count a block that already has the placed state.
    const unchanged = {excludePermutations: [BlockPermutation.resolve(placed.id, placed.states)]};
    const replaced = filters ?? (mode === "keep" ? [{id: AIR, states: {}}] : undefined);
    const whole = new Set(replaced?.filter(({states}) => !Object.keys(states).length).map(({id}) => id));
    const partial = replaced?.filter(({id}) => !whole.has(id)) ?? [];
    const solid = [...whole].filter(id => id !== AIR && id !== WATER), partialIds = [...new Set(partial.map(({id}) => id))];
    let count = 0;
    for (const box of boxes) {
      const [x, y, z] = box.from, [x2, y2, z2] = box.to;
      const find = (filter: BlockFilter) => target.getBlocks(new BlockVolume({x, y, z}, {x: x2, y: y2, z: z2}), filter);
      const number = (filter: BlockFilter) => find(filter).getCapacity();
      const blocks = () => number({excludeTypes: [AIR]});
      if (!replaced) {
        count += placed.id === AIR ? blocks() : volume(box) - blocks() + number({excludeTypes: [AIR], ...unchanged});
        continue;
      }
      if (whole.has(AIR) && placed.id !== AIR) count += volume(box) - blocks();
      // Without the positions that have a block other than water, only the water that is a block itself remains.
      if (whole.has(WATER)) count += number({excludeTypes: [AIR], ...(placed.id === WATER && unchanged)}) - number({excludeTypes: [AIR, WATER]});
      if (solid.length && number({includeTypes: solid})) {
        count += number({includeTypes: solid, excludeTypes: solid.flatMap(aliasesOf).filter(id => !whole.has(id)), ...unchanged});
      }
      if (partialIds.length) for (const location of find({includeTypes: partialIds, ...unchanged}).getBlockLocationIterator()) {
        const block = target.getBlock(location);
        if (block && partial.some(({id, states}) => block.typeId === id && block.matches(id, states))) count++;
      }
    }
    return count;
  });
  return result.ok ? result.value : undefined;
}
