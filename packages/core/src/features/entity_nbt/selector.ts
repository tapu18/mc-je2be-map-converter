import type { EntitySelector } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { matchesNbt } from "../../runtime/nbt-path.ts";
import { legacyFallDistance } from "./equipment.ts";
import { itemPatternFields, matchesItemPattern, playerItemFields, unsupportedItemPattern } from "./item-pattern.ts";
import { matchVirtualEntityPath } from "./virtual.ts";

/** `PickupDelay` is a field of dropped items, `Age` of dropped items and mobs that grow up, and `XpLevel` of players; Java omits them elsewhere. */
const scalarFields = ["OnGround", "NoGravity", "PickupDelay", "Age", "XpLevel", "fall_distance", "FallDistance", legacyFallDistance, "SleepTimer"];
const interactionFields = ["interaction", "attack", "width", "height", "response"];
const supported = "Supported fields are Item, SelectedItem, player Inventory, equipment and XpLevel, dropped item PickupDelay, Age, OnGround, fall_distance, FallDistance, player SleepTimer and armor stand NoGravity";

/** Whether `nbt=` compares item stacks, for the converter's shared-state analysis. */
export const selectorNbtReadsItems = (pattern: NbtCompound): boolean => [...itemPatternFields].some(key => pattern.value.has(key));

const selectsPlayers = ({variable, arguments: args}: EntitySelector) => ["a", "p", "r", "s"].includes(variable)
  || args.some(({key, value, negated}) => key === "type" && !negated && value.kind === "resource" && /^(?:minecraft:)?player$/.test(value.id));

export function unsupportedSelectorNbt(selector: EntitySelector): string | undefined {
  for (const {value} of selector.arguments) {
    if (value.kind !== "nbt" || value.value.type !== "compound") continue;
    for (const [key, tag] of value.value.value) {
      if (scalarFields.includes(key) || interactionFields.includes(key)) continue;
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

/** Read only the projected fields used by this predicate. Ordinary absence is a non-match. */
export function matchesEntityNbt(host: ExecutionHost | undefined, entity: RuntimeEntity, pattern: NbtCompound): boolean | string {
  const root = nbt.compound({}), scalars = nbt.compound({}), items: [string, NbtTag][] = [];
  for (const [key, tag] of pattern.value) {
    if (itemPatternFields.has(key)) { items.push([key, tag]); continue; }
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
  if (!matchesNbt(root, scalars)) return false;
  for (const [key, tag] of items) {
    const result = matchesItemPattern(host, entity, key, tag);
    if (result !== true) return result;
  }
  return true;
}
