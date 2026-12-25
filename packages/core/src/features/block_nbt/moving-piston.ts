// The block entity of a moving piston (#1420). Bedrock scripts see only `moving_block`, so the pack ships a structure with a
// moving block for each block that a condition names, and the host compares the world's with those
// (docs/findings/04-Script-API/1420-moving-piston.md).
import { DEFAULT_BLOCK_VERSION, buildMcstructure } from "../../bedrock/mcstructure.ts";
import { isEarlierJavaRelease } from "../../command/java-release.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../../command/parser.ts";
import { blockStateKey, type BedrockBlockState, type MappingLookup } from "../../mappings/mappings.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { movingBlockKey, movingPistonOffset, movingStructureId } from "./moving-piston-keys.ts";

/** Blocks with more Bedrock states than this are not compared: each state costs two structure placements per read. */
const MAX_STATES = 32;

/** The first Java release that saves `facing` as a byte (poc/moving-piston). */
const BYTE_FACING = "1.21.5";

/** The Java block that a `blockState` pattern names, when the name alone decides whether it matches. */
function namedBlock(pattern: NbtTag, mappings: MappingLookup, legacy: boolean): string | undefined {
  const named = (tag: NbtTag | undefined) => tag?.type === "string" ? tag.value.includes(":") ? tag.value : "minecraft:" + tag.value : undefined;
  if (legacy) return pattern.type === "compound" && pattern.value.size === 1 ? named(pattern.value.get("Name")) : undefined;
  // 26.3 writes a block without properties as a string, and any other as `{id, properties}`.
  const plain = pattern.type === "string";
  const id = plain ? named(pattern) : pattern.type === "compound" && pattern.value.size === 1 ? named(pattern.value.get("id")) : undefined;
  return id && !mappings.blockProperties(id)?.length === plain ? id : undefined;
}

/** The Bedrock states of a Java block, or undefined when a moving one cannot be told from other blocks. */
export function movingBlockStates(id: string, mappings: MappingLookup): BedrockBlockState[] | undefined {
  const states = new Map<string, {bedrock: BedrockBlockState; rows: number; shared: number}>();
  for (const {java, bedrock} of mappings.placementRows(id)) {
    const mapped = mappings.block(java.id, java.states), key = blockStateKey(bedrock), known = states.get(key);
    if (mapped.status !== "mapped") return;
    if (known) known.rows++;
    else states.set(key, {bedrock, rows: 1, shared: mapped.sharedBy});
  }
  const found = [...states.values()];
  // Another Java block with the same Bedrock state would match too.
  return found.length && found.length <= MAX_STATES && found.every(({rows, shared}) => rows === shared) ? found.map(({bedrock}) => bedrock) : undefined;
}

/** The compound that a condition on a block compares, with a way to replace it. */
function blockPattern(step: ExecuteStep): {node: ParsedNode; pattern: NbtCompound; replace(pattern: NbtCompound): void} | undefined {
  if (step.kind !== "if" && step.kind !== "unless") return;
  const node = step.nodes[step.nodes[0]?.name === "block" ? 2 : step.nodes[0]?.name === "data" && step.nodes[1]?.name === "block" ? 3 : -1], value = node?.value;
  if (!node) return;
  if (value?.kind === "block" && value.nbt?.type === "compound") return {node, pattern: value.nbt, replace: pattern => { value.nbt = pattern; }};
  const root = value?.kind === "nbtPath" ? value.path[0] : undefined;
  if (value?.kind === "nbtPath" && root?.kind === "filter" && root.filter.type === "compound") {
    return {node, pattern: root.filter, replace: filter => { value.path = [{...root, filter}, ...value.path.slice(1)]; }};
  }
}

/**
 * Conversion only: rewrite conditions on moving pistons to what the host exposes: the block of `blockState` by name under
 * {@link movingBlockKey}, and the type that the fixed Java version gives `facing`. A `blockState` that stays as written is
 * rejected by the capability check, as are those of macro lines.
 */
export function prepareMovingBlocks(ir: CommandIR, mappings: MappingLookup, sourceVersion: string): void {
  for (const step of ir.context) {
    const found = blockPattern(step);
    if (!found) continue;
    const entries = new Map(found.pattern.value), state = entries.get("blockState"), facing = entries.get("facing");
    const id = state && namedBlock(state, mappings, isEarlierJavaRelease(sourceVersion, "26.3"));
    if (id && movingBlockStates(id, mappings)) {
      entries.delete("blockState");
      entries.set(movingBlockKey, nbt.string(id));
    }
    // Only moving pistons have a `facing`. It was an int, and patterns compare the type too.
    if (isEarlierJavaRelease(sourceVersion, BYTE_FACING)) {
      if (facing?.type === "int") entries.set("facing", nbt.byte(facing.value));
      else if (facing?.type === "byte") entries.set("facing", nbt.int(facing.value));
    }
    found.replace(nbt.compound(entries));
  }
  if (ir.command?.run) prepareMovingBlocks(ir.command.run, mappings, sourceVersion);
}

/** The block a prepared condition compares with a moving one. */
export function comparedMovingBlock(step: ExecuteStep): string | undefined {
  const id = blockPattern(step)?.pattern.value.get(movingBlockKey);
  return id?.type === "string" ? id.value : undefined;
}

/** Structures of one moving block each. The piston is {@link movingPistonOffset} from the block. */
export function movingBlockStructures(blocks: readonly (readonly BedrockBlockState[])[]): [string, Uint8Array][] {
  const state = ({id, states}: BedrockBlockState) => nbt.compound({name: nbt.string(id), version: nbt.int(DEFAULT_BLOCK_VERSION), states: nbt.compound(Object.fromEntries(
    Object.entries(states).map(([key, value]) => [key, typeof value === "string" ? nbt.string(value) : typeof value === "boolean" ? nbt.byte(value ? 1 : 0) : nbt.int(value)])))});
  const [x, y, z] = movingPistonOffset;
  return blocks.flatMap((states, block) => states.flatMap((moving, index) => [false, true].map((extending): [string, Uint8Array] => [
    movingStructureId(block, index, extending), buildMcstructure({size: [1, 1, 1], blocks: [{pos: [0, 0, 0], name: "minecraft:moving_block", blockEntity: nbt.compound({
      id: nbt.string("MovingBlock"), isMovable: nbt.byte(1), expanding: nbt.byte(extending ? 1 : 0),
      movingBlock: state(moving), movingBlockExtra: state({id: "minecraft:air", states: {}}),
      pistonPosX: nbt.int(x), pistonPosY: nbt.int(y), pistonPosZ: nbt.int(z),
    })}]}),
  ])));
}
