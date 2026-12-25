import type { EntitySelector } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { matchesNbt } from "../../runtime/nbt-path.ts";
import { bedrockEffect } from "../effect/ids.ts";
import type { FallingJavaBlock } from "../entity/special-summon.ts";
import { legacyFallDistance } from "./equipment.ts";
import { itemPatternFields, matchesItemPattern, playerItemFields, unsupportedItemPattern } from "./item-pattern.ts";
import { matchVirtualEntityPath } from "./virtual.ts";

/** `PickupDelay` is a field of dropped items, `Age` of dropped items and mobs that grow up, and `XpLevel` of players; Java omits them elsewhere. */
const scalarFields = ["OnGround", "NoGravity", "PickupDelay", "Age", "XpLevel", "fall_distance", "FallDistance", legacyFallDistance, "SleepTimer"];
/** Fields that only `nbt=` reads, and `data` of markers and interactions (#1423). */
const comparedFields = ["data", "BlockState", "active_effects"];
const interactionFields = ["interaction", "attack", "width", "height", "response"];
const supported = "Supported fields are Item, SelectedItem, player Inventory, equipment and XpLevel, dropped item PickupDelay, Age, OnGround, fall_distance, FallDistance, player SleepTimer, armor stand NoGravity, marker and interaction data, falling block BlockState and the id of active_effects";

/** Whether `nbt=` compares item stacks, for the converter's shared-state analysis. */
export const selectorNbtReadsItems = (pattern: NbtCompound): boolean => [...itemPatternFields].some(key => pattern.value.has(key));

const effectId = (effect: NbtTag): string | undefined => {
  const id = effect.type === "compound" && effect.value.size === 1 ? effect.value.get("id") : undefined;
  return id?.type === "string" ? id.value : undefined;
};
function unsupportedCompared(key: string, tag: NbtTag): string | undefined {
  if (key === "BlockState" && tag.type === "compound") {
    const other = [...tag.value.keys()].find(name => name !== "id" && name !== "properties");
    if (other) return `unsupported entity NBT: nbt= cannot read BlockState.${other}; Java 26.3 saves id and properties`;
  }
  if (key !== "active_effects" || tag.type !== "list") return;
  if (!tag.value.length) return "unsupported entity NBT: nbt= cannot read an empty active_effects";
  // Java 26.3 never matches a list with more compounds than the entity has effects, and the host cannot count them.
  if (new Set(tag.value.map(effectId)).size < tag.value.length) return "unsupported entity NBT: nbt= cannot read active_effects that name an effect twice";
  for (const effect of tag.value) {
    const id = effectId(effect);
    if (id === undefined) return "unsupported entity NBT: nbt= cannot read active_effects by anything but the id";
    // Bedrock never has the other effects, so a mismatch would hide the missing one.
    if (id.startsWith("minecraft:") && !bedrockEffect(id)) return `unsupported entity NBT: nbt= cannot read active_effects: no Bedrock effect for ${id}`;
  }
}

const selectsPlayers = ({variable, arguments: args}: EntitySelector) => ["a", "p", "r", "s"].includes(variable)
  || args.some(({key, value, negated}) => key === "type" && !negated && value.kind === "resource" && /^(?:minecraft:)?player$/.test(value.id));

export function unsupportedSelectorNbt(selector: EntitySelector): string | undefined {
  for (const {value} of selector.arguments) {
    if (value.kind !== "nbt" || value.value.type !== "compound") continue;
    for (const [key, tag] of value.value.value) {
      if (scalarFields.includes(key) || interactionFields.includes(key)) continue;
      if (comparedFields.includes(key)) {
        const reason = unsupportedCompared(key, tag);
        if (reason) return reason;
        continue;
      }
      if (!itemPatternFields.has(key)) return `unsupported entity NBT: nbt= cannot read ${key}. ${supported}`;
      if (playerItemFields.has(key) && !selectsPlayers(selector)) {
        return `unsupported entity NBT: nbt= cannot read ${key === "equipment" ? key : "Inventory"} of entities other than players`;
      }
      const reason = unsupportedItemPattern(key, tag);
      if (reason) return `unsupported entity NBT: nbt= ${reason}`;
    }
  }
}

/** Used at runtime and by the converter, including lines whose terminal runs in core. */
export function entitySelectorNbtRejection(ir: CommandIR): string | undefined {
  for (const {value} of [...ir.context.flatMap(step => step.nodes), ...(ir.command?.nodes ?? [])]) {
    if (value?.kind !== "selector") continue;
    const reason = unsupportedSelectorNbt(value.selector);
    if (reason) return reason;
  }
  if (ir.command?.run) return entitySelectorNbtRejection(ir.command.run);
}

function matchesFallingBlock(block: FallingJavaBlock, pattern: NbtTag): boolean | string {
  const {id, properties, partial} = block;
  if (partial) {
    const tested = pattern.type === "compound" ? pattern.value.get("id") ?? nbt.string(id) : pattern;
    return tested.type === "string" && tested.value === id && `unsupported entity NBT: the states of the falling ${id} are not known`;
  }
  return matchesNbt(properties ? nbt.compound({id: nbt.string(id), properties: nbt.compound(Object.fromEntries(Object.entries(properties).map(([key, state]) => [key, nbt.string(state)])))}) : nbt.string(id), pattern);
}

/** The fields that a value read as a whole does not cover. */
function matchesCompared(host: ExecutionHost | undefined, entity: RuntimeEntity, key: string, pattern: NbtTag, looseLists?: true): boolean | string {
  if (key === "BlockState") {
    if (entity.type !== "minecraft:falling_block") return false;
    const block = host?.readFallingBlock?.(entity.id);
    if (!block) return "unsupported entity NBT: BlockState is unavailable from the host";
    return "error" in block ? block.error : matchesFallingBlock(block, pattern);
  }
  if (key === "active_effects") {
    if (pattern.type !== "list") return false;
    // Each compound of the pattern needs an effect of its own ID, whatever their order.
    for (const effect of pattern.value) {
      const id = effectId(effect)!;
      if (!bedrockEffect(id)) return false;
      const read = host?.readEntityEffect?.(entity.id, id);
      if (!read) return `unsupported entity NBT: active_effects ${id} is unavailable from the host`;
      if (!read.effect) return false;
    }
    return true;
  }
  const field = matchVirtualEntityPath(host, entity, [{kind: "key", key}]);
  if (!field.ok) return field.error;
  // Java leaves out empty data (scenarios/datapack/nbt-selector-fields).
  const data = field.values[0];
  return data?.type === "compound" && data.value.size > 0 && matchesNbt(data, pattern, looseLists);
}

/** Read only the projected fields used by this predicate. Ordinary absence is a non-match. */
export function matchesEntityNbt(host: ExecutionHost | undefined, entity: RuntimeEntity, pattern: NbtCompound, looseLists?: true): boolean | string {
  const root = nbt.compound({}), scalars = nbt.compound({}), items: [string, NbtTag][] = [], compared: [string, NbtTag][] = [];
  for (const [key, tag] of pattern.value) {
    if (itemPatternFields.has(key)) { items.push([key, tag]); continue; }
    if (comparedFields.includes(key)) { compared.push([key, tag]); continue; }
    scalars.value.set(key, tag);
    if (key === "XpLevel") {
      if (entity.type !== "minecraft:player") continue;
      if (entity.level === undefined) return "unsupported entity NBT: XpLevel is unavailable from the host";
      root.value.set(key, nbt.int(entity.level));
      continue;
    }
    if (key === "PickupDelay" && entity.type !== "minecraft:item") continue;
    if (!scalarFields.includes(key) && !(entity.type === "minecraft:interaction" && interactionFields.includes(key))) continue;
    const field = matchVirtualEntityPath(host, entity, [{kind: "key", key}]);
    if (!field.ok) return field.error;
    if (field.values[0]) root.value.set(key, field.values[0]);
  }
  if (!matchesNbt(root, scalars, looseLists)) return false;
  for (const [key, tag] of compared) {
    const result = matchesCompared(host, entity, key, tag, looseLists);
    if (result !== true) return result;
  }
  for (const [key, tag] of items) {
    const result = matchesItemPattern(host, entity, key, tag, looseLists);
    if (result !== true) return result;
  }
  return true;
}
