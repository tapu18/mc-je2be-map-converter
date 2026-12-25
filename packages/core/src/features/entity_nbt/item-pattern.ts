import { nbt, type NbtTag } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { isFrameType } from "../entity/frame.ts";
import { legacyInventory } from "./equipment.ts";
import { nameTagComponent } from "./source-stacks.ts";

// Item fields in a pattern for the whole entity: `nbt=` of selectors and the root filter of `data entity` conditions (#1424).

/** Item fields that only players have here. */
export const playerItemFields: ReadonlySet<string> = new Set(["equipment", "Inventory", legacyInventory]);
export const itemPatternFields: ReadonlySet<string> = new Set(["Item", "SelectedItem", ...playerItemFields]);
/** Slots of a player's `equipment`. Java keeps the held stack in Inventory, so `mainhand` is never there (#893). */
const playerSlots = ["head", "chest", "legs", "feet", "offhand"];
const stackComponents = new Set(["minecraft:custom_data", "minecraft:custom_model_data", "minecraft:damage", "minecraft:enchantment_glint_override", "minecraft:item_name", nameTagComponent]);

function unsupportedStack(path: string, stack: NbtTag, slot = false): string | undefined {
  if (stack.type !== "compound") return;
  for (const [name, field] of stack.value) {
    if (name === "id" || name === "count" || slot && name === "Slot") continue;
    if (name === "components" && field.type === "compound" && field.value.size
      && [...field.value].every(([key, data]) => stackComponents.has(key) && (key !== "minecraft:custom_data" || data.type === "compound"))) continue;
    return `cannot read ${path}.${name}; only custom_data, custom_model_data, damage, enchantment_glint_override and item_name are supported under components`;
  }
}

/** Why the pattern of a field in {@link itemPatternFields} cannot be compared. */
export function unsupportedItemPattern(key: string, tag: NbtTag): string | undefined {
  if (!playerItemFields.has(key)) return unsupportedStack(key, tag);
  if (key !== "equipment") return tag.type === "list" ? tag.value.map(stack => unsupportedStack("Inventory", stack, true)).find(Boolean) : undefined;
  if (tag.type !== "compound") return;
  for (const [slot, stack] of tag.value) {
    if (slot !== "mainhand" && !playerSlots.includes(slot)) return `cannot read equipment.${slot}`;
    const reason = unsupportedStack(`equipment.${slot}`, stack);
    if (reason) return reason;
  }
}

/** Whether one item field of the pattern matches. The host compares each stack, so one without a Java ID does not stop the others. */
export function matchesItemPattern(host: ExecutionHost | undefined, entity: RuntimeEntity, key: string, pattern: NbtTag, looseLists?: true): boolean | string {
  const count = (path: readonly string[], filter: NbtTag, element = false): number | string => {
    if (filter.type !== "compound") return 0;
    // A serialized stack always has a count.
    const read = host?.readEntityItemNbt?.(entity.id, [...path.map(key => ({kind: "key", key}) as const),
      {kind: "filter", filter, ...(!element && {compound: true as const}), ...(looseLists && {looseLists})}, {kind: "key", key: "count"}])
      ?? {ok: false as const, error: "unsupported entity NBT: host cannot read item fields"};
    return read.ok ? read.values.length : read.error;
  };
  const stack = (...test: Parameters<typeof count>): boolean | string => {
    const found = count(...test);
    return typeof found === "string" ? found : found > 0;
  };
  if (key === "Item" || key === "SelectedItem") {
    const holds = key === "Item" ? entity.type === "minecraft:item" || isFrameType(entity.type) : entity.type === "minecraft:player";
    return holds && stack([key], pattern);
  }
  if (entity.type !== "minecraft:player") {
    return `unsupported entity NBT: cannot read ${key === "equipment" ? key : "Inventory"} of ${entity.type}`;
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
  if (pattern.value.length > 1 && !looseLists) {
    const stacks = count([key], nbt.compound({}), true);
    if (typeof stacks === "string") return stacks;
    if (stacks < pattern.value.length) return false;
  }
  if (pattern.value.length) return every(pattern.value, filter => stack([key], filter, true));
  const any = stack([key], nbt.compound({}), true);
  return typeof any === "string" ? any : !any;
}
