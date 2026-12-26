import { legacyEntityFields, legacyEquipmentSlots, legacySelectorNbt } from "../features/entity_nbt/equipment.ts";
import { nbt, type NbtTag } from "../nbt/nbt.ts";
import type { NbtPathNode } from "./arguments.ts";
import { mapSelectorNbt, normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR } from "./parser.ts";
import { mapTextPaths } from "./text-nbt-paths.ts";

function legacyEntityPath(path: NbtPathNode[]): NbtPathNode[] {
  const [root] = path;
  const filter = root?.kind === "filter" && root.compound && root.filter.type === "compound" ? [{...root, filter: legacySelectorNbt(root.filter)}] : [];
  const [field, ...rest] = path.slice(filter.length);
  const key = field?.kind === "key" && legacyEntityFields.get(field.key);
  if (key) return [...filter, {kind: "key", key}, ...rest];
  return filter.length ? [...filter, ...path.slice(1)] : path;
}

/** Java loads every slot from the list: those past its end are emptied, and further elements are ignored (#1571). */
function wholeSlots(key: string, tag: NbtTag): NbtTag {
  const slots = legacyEquipmentSlots.get(key);
  return slots && tag.type === "list" ? nbt.list("compound", slots.map((_, index) => tag.value[index] ?? nbt.compound({}))) : tag;
}

/** The hands and armor of a summoned entity and of its passengers, as the `equipment` that summon reads (#1571). */
function summonedEquipment(tag: NbtTag): NbtTag {
  if (tag.type !== "compound") return tag;
  const value = new Map(tag.value), passengers = value.get("Passengers"), equipment = new Map<string, NbtTag>();
  if (passengers?.type === "list") value.set("Passengers", {...passengers, value: passengers.value.map(summonedEquipment)});
  for (const field of ["HandItems", "ArmorItems"]) {
    const list = value.get(field);
    if (list?.type !== "list") continue;
    value.delete(field);
    legacyEquipmentSlots.get(legacyEntityFields.get(field)!)!.forEach((slot, index) => {
      const stack = list.value[index];
      if (stack?.type === "compound" && stack.value.size) equipment.set(slot, stack);
    });
  }
  if (equipment.size) value.set("equipment", {type: "compound", value: equipment});
  return {type: "compound", value};
}

/** Java 1.21.5 replaced the fixed-length HandItems/ArmorItems lists with a slot-keyed equipment compound and the float FallDistance with the double fall_distance. */
export function normalize1215Equipment(ir: CommandIR): CommandNormalization {
  return normalizeArguments(ir, (nodes, index, owner) => {
    const value = nodes[index]?.value;
    if (value?.kind === "selector") return mapSelectorNbt(value, legacySelectorNbt);
    if (value?.kind === "nbtPath" && ["data", "if", "unless", "store"].includes(owner) && nodes[index - 2]?.name === "entity") {
      return {...value, path: legacyEntityPath(value.path)};
    }
    if (value?.kind === "text") return {...value, value: mapTextPaths(value.value, (path, source) => source === "entity" ? legacyEntityPath(path) : path)};
    if (value?.kind === "nbt" && owner === "summon") return {...value, value: summonedEquipment(value.value)};
    if (value?.kind === "nbt" && owner === "data" && nodes[1]?.name === "entity") {
      const path = nodes[0]?.name === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
      const [first] = path, field = first?.kind === "key" ? legacyEntityFields.get(first.key) : undefined;
      if (field && path.length === 1 && nodes[4]?.name === "set") return {...value, value: wholeSlots(field, value.value)};
      // `data merge entity`, and `data modify entity … {…} merge value`, which merges into the root.
      if (value.value.type === "compound" && (!first || first.kind === "filter" && path.length === 1)
        && [...value.value.value.keys()].some(key => legacyEntityFields.has(key))) {
        return {...value, value: {type: "compound", value: new Map([...value.value.value].map(([key, tag]) => {
          const name = legacyEntityFields.get(key) ?? key;
          return [name, wholeSlots(name, tag)];
        }))}};
      }
    }
  });
}
