import { watchEffectGive } from "../features/effect/give-result.ts";
import { lecternJavaVersion, lecternPlacement } from "../features/lectern/placement.ts";
import { isAirId } from "../mappings/mappings.ts";
import type { TextFormat } from "../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../command/parser.ts";
import type { Frame, RuntimeState } from "./command.ts";
import { resolvePosition, type Block, type ExecutionContext, type ExecutionHost, type Position } from "./context.ts";
import type { ExecutionResult } from "./index.ts";
import { equalNbt } from "./nbt-mutation.ts";

type BlockFailure = Extract<ExecutionResult, {success: false}>;

export function blockCandidates(host: ExecutionHost, dimension: string, position: Position): readonly Block[] | BlockFailure {
  if (host.readBlockCandidates) return host.readBlockCandidates(dimension, position);
  const block = host.readBlock(dimension, position);
  return block ? [block] : {success: false, error: "block position not loaded"};
}

export const ambiguousBlock = {success: false, error: "ambiguous Java block state for this condition"} as const;

const isAir = (block: Block) => isAirId(block.id);

/** Whether a condition's block ID names this block. Bedrock has a single air, so every Java air variant names it (#1223). */
export const namesBlock = (id: string, actual: Block): boolean => actual.id === id || isAirId(id) && isAir(actual);

function sameBlock(left: Block, right: Block): boolean {
  return namesBlock(left.id, right) && Object.keys(left.states).length === Object.keys(right.states).length
    && Object.entries(left.states).every(([key, value]) => right.states[key] === value)
    && (!left.nbt || !!right.nbt && equalNbt(left.nbt, right.nbt));
}

export function blockPosition(node: ParsedNode, source: string, context: ExecutionContext, host?: ExecutionHost): Position {
  return resolvePosition(node, source, context, host).map(Math.floor) as Position;
}

/** Compare inclusive source bounds against the region starting at destination. */
export function compareBlockRegions(host: ExecutionHost, dimension: string, start: Position, end: Position, destination: Position, masked: boolean): number | false | Extract<ExecutionResult, {success: false}> {
  const min = start.map((value, axis) => Math.min(value, end[axis]!)) as Position;
  const size = start.map((value, axis) => Math.abs(value - end[axis]!) + 1) as Position;
  const [width, height, depth] = size;
  if (width * height * depth > 32768) return {success: false, error: "block region exceeds 32768 blocks"};
  for (const position of [start, end, destination]) {
    const result = blockCandidates(host, dimension, position);
    if ("error" in result) return result;
  }
  const sameRegion = min.every((value, axis) => value === destination[axis]);
  let count = 0;
  for (let z = 0; z < depth; z++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const left = blockCandidates(host, dimension, [min[0] + x, min[1] + y, min[2] + z]);
        if ("error" in left) return left;
        // Java masks only `air` and compares cave_air (datapack/execute-air), but Bedrock has a single air to mask.
        if (masked && left.every(isAir)) continue;
        if (masked && left.some(isAir)) return ambiguousBlock;
        if (sameRegion) {
          count++;
          continue;
        }
        const right = blockCandidates(host, dimension, [destination[0] + x, destination[1] + y, destination[2] + z]);
        if ("error" in right) return right;
        if (!left.some(a => right.some(b => sameBlock(a, b)))) return false;
        if (!left.every(a => right.every(b => sameBlock(a, b)))) return ambiguousBlock;
        count++;
      }
    }
  }
  return count;
}

/** Whether `setblock` is written through the host's block API instead of being delegated as a native command. */
export function isRuntimeSetblock(command: NonNullable<CommandIR["command"]>): boolean {
  if (command.name !== "setblock") return false;
  const [position, block, mode] = command.nodes;
  const value = block?.value;
  return position?.value?.kind === "coordinates" && position.value.coordinates.length === 3 && value?.kind === "block"
    && !value.nbt && !value.tag && (!mode || mode.name === "replace") && command.nodes.length <= 3;
}

export function* executeWorldCommand(state: RuntimeState, command: NonNullable<CommandIR["command"]>, context: ExecutionContext, source: string, grammarVersion?: string, textFormat: TextFormat = "snbt"): Frame<ExecutionResult | undefined> {
  const lectern = lecternPlacement(command);
  if (lectern && !("reason" in lectern) && grammarVersion === lecternJavaVersion && state.host?.placeLectern) {
    return state.host.placeLectern(context.dimension, blockPosition(command.nodes[0]!, source, context, state.host), lectern.book, lectern.keep);
  }
  const [position, block] = command.nodes;
  if (command.name === "setblock" && position && block?.value?.kind === "block" && block.value.sign) {
    return state.host?.placeSign?.(context.dimension, blockPosition(position, source, context, state.host), block.value.sign)
      ?? {success: false, error: "unsupported sign placement host"};
  }
  if (command.name === "setblock" && position && block?.value?.kind === "block" && block.value.container && block.value.nbt?.type === "compound") {
    return state.host?.placeContainer?.(context.dimension, blockPosition(position, source, context, state.host), {...block.value.container, nbt: block.value.nbt}, textFormat)
      ?? {success: false, error: "unsupported container placement host"};
  }
  if (state.host?.writeBlock && isRuntimeSetblock(command)) {
    const value = block!.value;
    if (value?.kind === "block") return state.host.writeBlock(context.dimension, blockPosition(position!, source, context, state.host), value);
  }
  if (state.host?.runNative) {
    const settle = watchEffectGive(state, command, source, context);
    const reported = yield {kind: "native", command, context, source};
    return settle ? settle(reported) : reported;
  }
}
