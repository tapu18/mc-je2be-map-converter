import type { EntitySelector } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { matchesNbt } from "../../runtime/nbt-path.ts";
import { isFrameType } from "../entity/frame.ts";
import { legacyFallDistance, legacyInventory } from "./equipment.ts";
import { nameTagComponent } from "./source-stacks.ts";
import { matchVirtualEntityPath } from "./virtual.ts";

/** `PickupDelay` is a field of dropped items, `Age` of dropped items and mobs that grow up, and `XpLevel` of players; Java omits them elsewhere. */
const scalarFields = ["OnGround", "NoGravity", "PickupDelay", "Age", "XpLevel", "fall_distance", "FallDistance", legacyFallDistance, "SleepTimer"];
const interactionFields = ["interaction", "attack", "width", "height", "response"];
const inventoryFields = new Set(["Inventory", legacyInventory]);
const itemFields = new Set(["Item", "SelectedItem", "equipment", ...inventoryFields]);
/** Slots of a player's `equipment`. Java keeps the held stack in Inventory, so `mainhand` is never there (#893). */
const playerSlots = ["head", "chest", "legs", "feet", "offhand"];
const stackComponents = new Set(["minecraft:custom_data", "minecraft:custom_model_data", "minecraft:damage", "minecraft:enchantment_glint_override", "minecraft:item_name", nameTagComponent]);
const supported = "Supported fields are Item, SelectedItem, player Inventory, equipment and XpLevel, dropped item PickupDelay, Age, OnGround, fall_distance, FallDistance, player SleepTimer and armor stand NoGravity";

/** Whether `nbt=` compares item stacks, for the converter's shared-state analysis. */
export const selectorNbtReadsItems = (pattern: NbtCompound): boolean => [...itemFields].some(key => pattern.value.has(key));

function unsupportedStack(path: string, stack: NbtTag, slot = false): string | undefined {
  if (stack.type !== "compound") return;
  for (const [name, field] of stack.value) {
    if (name === "id" || name === "count" || slot && name === "Slot") continue;
    if (name === "components" && field.type === "compound" && field.value.size
      && [...field.value].every(([key, data]) => stackComponents.has(key) && (key !== "minecraft:custom_data" || data.type === "compound"))) continue;
    return `unsupported entity NBT: nbt= cannot read ${path}.${name}; only custom_data, custom_model_data, damage, enchantment_glint_override and item_name are supported under components`;
  }
}

const selectsPlayers = ({variable, arguments: args}: EntitySelector) => ["a", "p", "r", "s"].includes(variable)
  || args.some(({key, value, negated}) => key === "type" && !negated && value.kind === "resource" && /^(?:minecraft:)?player$/.test(value.id));

export function unsupportedSelectorNbt(selector: EntitySelector): string | undefined {
  for (const {value} of selector.arguments) {
    if (value.kind !== "nbt" || value.value.type !== "compound") continue;
    for (const [key, tag] of value.value.value) {
      if (scalarFields.includes(key) || interactionFields.includes(key)) continue;
      let reason: string | undefined;
      if (key === "Item" || key === "SelectedItem") reason = unsupportedStack(key, tag);
      else if (inventoryFields.has(key) || key === "equipment") {
        const name = key === "equipment" ? key : "Inventory";
        if (!selectsPlayers(selector)) return `unsupported entity NBT: nbt= cannot read ${name} of entities other than players`;
        if (name === "Inventory") reason = tag.type === "list" ? tag.value.map(stack => unsupportedStack(name, stack, true)).find(Boolean) : undefined;
        else if (tag.type === "compound") for (const [slot, stack] of tag.value) {
          if (slot !== "mainhand" && !playerSlots.includes(slot)) return `unsupported entity NBT: nbt= cannot read equipment.${slot}`;
          reason ??= unsupportedStack(`equipment.${slot}`, stack);
        }
      } else return `unsupported entity NBT: nbt= cannot read ${key}. ${supported}`;
      if (reason) return reason;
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

/** Whether the item fields of the pattern match. The host compares each stack, so one without a Java ID does not stop the others. */
function matchesItems(host: ExecutionHost | undefined, entity: RuntimeEntity, key: string, pattern: NbtTag): boolean | string {
  const stack = (path: readonly string[], filter: NbtTag, element = false): boolean | string => {
    if (filter.type !== "compound") return false;
    // A serialized stack always has a count.
    const read = matchVirtualEntityPath(host, entity, [...path.map(key => ({kind: "key", key}) as const),
      {kind: "filter", filter, ...(!element && {compound: true as const})}, {kind: "key", key: "count"}]);
    return read.ok ? read.values.length > 0 : read.error;
  };
  if (key === "Item" || key === "SelectedItem") {
    const holds = key === "Item" ? entity.type === "minecraft:item" || isFrameType(entity.type) : entity.type === "minecraft:player";
    return holds && stack([key], pattern);
  }
  if (entity.type !== "minecraft:player") {
    return `unsupported entity NBT: nbt= cannot read ${key === "equipment" ? key : "Inventory"} of ${entity.type}`;
  }
  const every = <T>(values: Iterable<T>, test: (value: T) => boolean | string) => {
    for (const value of values) {
      const result = test(value);
      if (result !== true) return result;
    }
    return true;
  };
  if (key === "equipment") {
    if (pattern.type !== "compound") return false;
    if (pattern.value.size) return every(pattern.value, ([slot, filter]) => slot !== "mainhand" && stack([key, slot], filter));
    // Java omits the field while every slot is empty.
    for (const slot of playerSlots) {
      const worn = stack([key, slot], pattern);
      if (worn) return worn;
    }
    return false;
  }
  if (pattern.type !== "list") return false;
  if (pattern.value.length) return every(pattern.value, filter => stack([key], filter, true));
  const any = stack([key], nbt.compound({}), true);
  return typeof any === "string" ? any : !any;
}

/** Read only the projected fields used by this predicate. Ordinary absence is a non-match. */
export function matchesEntityNbt(host: ExecutionHost | undefined, entity: RuntimeEntity, pattern: NbtCompound): boolean | string {
  const root = nbt.compound({}), scalars = nbt.compound({}), items: [string, NbtTag][] = [];
  for (const [key, tag] of pattern.value) {
    if (itemFields.has(key)) { items.push([key, tag]); continue; }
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
    const result = matchesItems(host, entity, key, tag);
    if (result !== true) return result;
  }
  return true;
}
