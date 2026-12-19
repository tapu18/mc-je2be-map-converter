import { nativeCommandLines, type Position } from "@je2be/core/host";
import { BlockPermutation, BlockVolume, world } from "@minecraft/server";
import { attempt } from "./host-result.ts";

// Java's result of `fill … replace <filter>` (#1085). BDS reports successCount 1 however many blocks a fill changes.

type State = {id: string; states: Record<string, string | number | boolean>};
const filtered = /^fill (?:\S+ ){6}(\S+)(?: \[(.*?)\])? replace (\S+)(?: \[(.*)\])?$/;
/** Placed `flowing_*` fluids read back with the still ID (#340). */
const visible = (id: string) => (id.includes(":") ? id : `minecraft:${id}`).replace(/^minecraft:flowing_(water|lava)$/, "minecraft:$1");
const readState = (id: string, states = ""): State => ({id: visible(id), states: JSON.parse(`{${states.replaceAll('"=', '":')}}`) as State["states"]});

/** The placed state and the filters of the BE commands that one Java `fill … replace <filter>` became. */
export function filledStates(command: string): {placed: State; filters: State[]} | undefined {
  const parts = nativeCommandLines(command).map(line => filtered.exec(line));
  if (!parts.every(part => part !== null)) return;
  return {placed: readState(parts[0]![1]!, parts[0]![2]), filters: parts.map(part => readState(part[3]!, part[4]))};
}

/** Count, before the fill, the blocks it will change. Undefined when the volume cannot be read; the fill then fails too. */
export function countFill(dimension: string, [from, to]: readonly [Position, Position], command: string): number | undefined {
  const fill = filledStates(command);
  if (!fill) return;
  const {placed, filters} = fill;
  const corner = ([x, y, z]: Position) => ({x: Math.floor(x), y: Math.floor(y), z: Math.floor(z)});
  const result = attempt(() => {
    const target = world.getDimension(dimension);
    // Java does not count a block that already has the placed state.
    const found = target.getBlocks(new BlockVolume(corner(from), corner(to)), {
      includeTypes: [...new Set(filters.map(filter => filter.id))], excludePermutations: [BlockPermutation.resolve(placed.id, placed.states)],
    });
    if (filters.every(filter => !Object.keys(filter.states).length)) return found.getCapacity();
    let count = 0;
    for (const location of found.getBlockLocationIterator()) {
      const block = target.getBlock(location);
      if (block && filters.some(filter => block.matches(filter.id, filter.states))) count++;
    }
    return count;
  });
  return result.ok ? result.value : undefined;
}
