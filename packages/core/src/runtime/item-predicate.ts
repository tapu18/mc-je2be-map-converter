import type { MappingLookup } from "../mappings/mappings.ts";
import { isEarlierJavaRelease } from "../command/java-release.ts";
import { currentId } from "../command/renamed-ids.ts";
import { parseSnbt } from "../command/snbt.ts";
import { upgrade1_20_2ItemTag } from "../command/normalize-1-20-2.ts";
import { legacyItemTag, nameTagComponent } from "../features/entity_nbt/source-stacks.ts";
import { bedrockItemName } from "../features/item/name.ts";
import { nbt, type NbtCompound, type NbtTag } from "../nbt/nbt.ts";
import { equalNbt } from "./nbt-mutation.ts";
import { hasLongList } from "../command/normalize-loose-lists.ts";
import { matchesNbt } from "./nbt-path.ts";
import { bounds, inBounds, keys, object, resourceIds, type Bounds } from "./predicate-json.ts";

// Item predicates of entity_properties equipment (#582) and advancement triggers (#667), compared with Java in
// scenarios/datapack/predicate-entity-state, predicate-item-components and advancement-conditions.servers.test.ts. Definitions are saved as JSON, so NBT stays in its source form until it is compared.

export const equipmentSlots = ["mainhand", "offhand", "head", "chest", "legs", "feet"] as const;
export type EquipmentSlotName = typeof equipmentSlots[number];

/** A non-empty stack as far as the host can read it. An absent field could not be read. */
export interface EquippedItem {
  /** Java item ID. Null: the stack has no unambiguous Java ID, so it is none of the mapped IDs. */
  id?: string | null;
  count?: number;
  /** Java-format data components, including minecraft:damage (0 when undamaged) on damageable items, and the shown name (`nameTagComponent`). */
  components?: NbtCompound;
}

const modelLists = {floats: "float", flags: "byte", strings: "string", colors: "int"} as const;
type ModelList = keyof typeof modelLists;
type ModelData = Partial<Record<ModelList, (number | string | boolean)[]>>;
export interface ItemTest {
  items?: string[];
  count?: Bounds;
  /** Exact component values. */
  model?: ModelData;
  data?: unknown;
  /** Literal text of item_name. */
  name?: string;
  /** custom_name, as the name the Bedrock stack shows. */
  nameTag?: string;
  /** enchantment_glint_override. */
  glint?: boolean;
  /** A custom_model_data component with any value. */
  hasModel?: boolean;
  /** Partial custom_data match: SNBT, or a JSON object without numbers. */
  dataSubset?: unknown;
  /** Lists of `dataSubset` may be longer than the lists they match, as up to Java 1.20.4 (#1480). */
  looseLists?: true;
  damage?: Bounds;
}

const customData = "minecraft:custom_data", customModelData = "minecraft:custom_model_data", damage = "minecraft:damage";
const customName = "minecraft:custom_name", itemName = "minecraft:item_name", glint = "minecraft:enchantment_glint_override";
/** Items whose Java default components override the glint. */
export const glintsByDefault = new Set(["enchanted_book", "enchanted_golden_apple", "end_crystal", "experience_bottle", "nether_star", "written_book", "debug_stick"].map(id => "minecraft:" + id));
const namespaced = (id: string) => id.includes(":") ? id : `minecraft:${id}`;
const component = (v: unknown, read: (name: string, value: unknown) => void) => {
  for (const [name, value] of Object.entries(object(v))) read(namespaced(name), value);
};

/** Java picks an NBT number type for a JSON number; only SNBT states it, so JSON numbers are rejected. */
function jsonNbt(v: unknown): NbtTag {
  if (typeof v === "string") return nbt.string(v);
  if (typeof v === "boolean") return nbt.byte(Number(v));
  if (Array.isArray(v)) {
    const values = v.map(jsonNbt);
    if (values.some(value => value.type !== values[0]!.type)) throw Error("unsupported mixed list in custom_data JSON");
    return values.length ? nbt.list(values[0]!.type, values) : {type: "list", elementType: "end", value: []};
  }
  if (typeof v === "number") throw Error("unsupported JSON number in custom_data; its NBT type is not stated");
  return nbt.compound(Object.fromEntries(Object.entries(object(v)).map(([key, value]) => [key, jsonNbt(value)])));
}
function dataNbt(v: unknown): NbtCompound {
  const tag = typeof v === "string" ? parseSnbt(v) : jsonNbt(v);
  if (tag.type !== "compound") throw Error("expected custom_data compound");
  return tag;
}

function modelData(v: unknown): ModelData {
  const o = object(v); keys(o, Object.keys(modelLists));
  const result: ModelData = {};
  for (const [name, type] of Object.entries(modelLists) as [ModelList, typeof modelLists[ModelList]][]) {
    const list = o[name];
    if (list === undefined) continue;
    const valid = (entry: unknown) => type === "string" ? typeof entry === "string" : type === "byte" ? typeof entry === "boolean"
      : typeof entry === "number" && Number.isFinite(entry) && (type === "float" || Number.isInteger(entry));
    if (!Array.isArray(list) || !list.every(valid)) throw Error(`unsupported custom_model_data ${name}`);
    // An empty list equals an omitted one.
    if (list.length) result[name] = list as (number | string | boolean)[];
  }
  return result;
}

/** Java compares parsed text, so "x" equals {text: "x"}. Styled and dynamic text is not compared. */
function literalName(v: unknown): string {
  if (typeof v === "string") return v;
  const o = object(v); keys(o, ["text"], "item_name field");
  if (typeof o.text !== "string") throw Error("expected item_name text");
  return o.text;
}
function matchesName(tag: NbtTag | undefined, name: string): boolean {
  const value = tag?.type === "compound" && tag.value.size === 1 ? tag.value.get("text") : tag;
  return value?.type === "string" && value.value === name;
}

/**
 * Item `nbt` up to Java 1.20.4: the runtime stores such stacks as converted components, so a subset of the old tag is a
 * custom_data subset, and CustomModelData is the only float of custom_model_data (the same split as normalize-1-20-5.ts).
 */
function legacyItemNbt(v: unknown, sourceVersion: string): Pick<ItemTest, "model" | "nameTag" | "dataSubset" | "looseLists"> {
  if (typeof v !== "string") throw Error("expected item SNBT");
  const written = dataNbt(v), tag = isEarlierJavaRelease(sourceVersion, "1.20.2") ? upgrade1_20_2ItemTag(written, undefined, false) : written, {model, name, data} = legacyItemTag(tag);
  // The subset is saved as written, so it cannot leave out the other keys.
  if (data && data.value.size !== tag.value.size) throw Error("unsupported legacy item NBT that mixes custom and vanilla keys");
  return {...(model !== undefined && {model: {floats: [model]}}), ...(name !== undefined && {nameTag: name}), ...(data && {dataSubset: v, ...(hasLongList(data) && {looseLists: true as const})})};
}

/** The Bedrock name of a `custom_name`: JSON in a string before Java 1.21.5, the text itself since. */
function customNameTag(v: unknown, sourceVersion: string): string {
  const legacy = isEarlierJavaRelease(sourceVersion, "1.21.5");
  if (legacy && typeof v !== "string") throw Error("expected custom_name JSON string");
  const name = bedrockItemName(nbt.string(legacy ? v as string : JSON.stringify(v)), true);
  if (name === undefined) throw Error("unsupported custom_name; only static text is compared");
  return name;
}

/** Items before Java 1.20.5 have `nbt` instead of components. */
export function readItemTest(raw: unknown, mappings?: MappingLookup, sourceVersion = "26.3"): ItemTest {
  const legacy = isEarlierJavaRelease(sourceVersion, "1.20.5");
  const o = object(raw); keys(o, ["items", "count", ...(legacy ? ["nbt"] : ["components", "predicates", "custom_data"])], "item field");
  // `custom_data` beside `components` is not a field, and Java ignores it (measured on 1.20.6 and 1.21.11, #914).
  const test: ItemTest = {};
  if (o.nbt !== undefined) Object.assign(test, legacyItemNbt(o.nbt, sourceVersion));
  if (o.items !== undefined) {
    test.items = resourceIds(o.items).map(id => currentId(id, sourceVersion));
    for (const id of test.items) if (mappings && !mappings.scriptItem(id)) throw Error(`inexact item mapping ${id}`);
  }
  if (o.count !== undefined) test.count = bounds(o.count);
  if (o.components !== undefined) component(o.components, (name, value) => {
    if (name === customModelData) test.model = modelData(value);
    else if (name === customData) { dataNbt(value); test.data = value; }
    else if (name === customName) test.nameTag = customNameTag(value, sourceVersion);
    else if (name === itemName) {
      // Before 1.21.5 the text is JSON inside a string.
      if (isEarlierJavaRelease(sourceVersion, "1.21.5")) throw Error("unsupported item_name JSON string");
      test.name = literalName(value);
    } else if (name === glint && typeof value === "boolean") test.glint = value;
    else throw Error(`unsupported component ${name}`);
  });
  if (o.predicates !== undefined) component(o.predicates, (name, value) => {
    if (name === customData) { dataNbt(value); test.dataSubset = value; }
    else if (name === damage) {
      const range = object(value); keys(range, ["damage"], "damage predicate field");
      test.damage = range.damage === undefined ? {} : bounds(range.damage);
    // Java checks only that the component exists and ignores the value here (measured on 1.21.11 and 26.3, #667).
    } else if (name === customModelData) test.hasModel = true;
    else throw Error(`unsupported component predicate ${name}`);
  });
  return test;
}

export type EquipmentTest = Partial<Record<EquipmentSlotName, ItemTest>>;
export function readEquipmentTest(raw: unknown, mappings?: MappingLookup, sourceVersion?: string): EquipmentTest {
  const o = object(raw); keys(o, [...equipmentSlots], "slot");
  if (!Object.keys(o).length) throw Error("unsupported empty condition");
  return Object.fromEntries(Object.entries(o).map(([slot, item]) => [slot, readItemTest(item, mappings, sourceVersion)]));
}

/** Slot ranges of `slots`: an equipment slot, the number of a container slot, or the player's cursor. */
export type SlotName = EquipmentSlotName | number | "cursor";
export type SlotsTest = {slots: SlotName[] | "container"; test: ItemTest}[];
const armor: EquipmentSlotName[] = ["head", "chest", "legs", "feet"];
const namedSlots: Record<string, SlotName[] | "container"> = {
  "container.*": "container", "hotbar.*": Array.from({length: 9}, (_, i) => i), "inventory.*": Array.from({length: 27}, (_, i) => 9 + i),
  weapon: ["mainhand"], "weapon.mainhand": ["mainhand"], "weapon.offhand": ["offhand"], "weapon.*": ["mainhand", "offhand"],
  "armor.*": armor, ...Object.fromEntries(armor.map(name => ["armor." + name, [name]])), "player.cursor": ["cursor"],
};
const numberedSlots: Record<string, [first: number, size: number]> = {container: [0, 54], hotbar: [0, 9], inventory: [9, 27]};
function slotRange(name: string): SlotName[] | "container" {
  if (Object.hasOwn(namedSlots, name)) return namedSlots[name]!;
  const [, kind, digits] = /^(container|hotbar|inventory)\.(\d+)$/.exec(name) ?? [], [first, size] = numberedSlots[kind ?? ""] ?? [0, 0];
  if (!(Number(digits) < size)) throw Error(`unsupported slot range ${name}`);
  return [first + Number(digits)];
}
export function readSlotsTest(raw: unknown, mappings?: MappingLookup, sourceVersion?: string): SlotsTest {
  return Object.entries(object(raw)).map(([name, item]) => ({slots: slotRange(name), test: readItemTest(item, mappings, sourceVersion)}));
}

function matchesModel(tag: NbtTag | undefined, model: ModelData): boolean {
  if (tag?.type !== "compound") return false;
  return (Object.keys(modelLists) as ModelList[]).every(name => {
    const list = tag.value.get(name), expected = model[name] ?? [];
    const actual = list?.type === "list" ? list.value : [];
    return actual.length === expected.length && actual.every((entry, i) => {
      const value = expected[i]!;
      return entry.value === (typeof value === "boolean" ? Number(value) : entry.type === "float" ? Math.fround(value as number) : value);
    });
  });
}

/** Whether a test needs the components of the stack. */
export const testsComponents = (test: ItemTest): boolean => Object.entries(test).some(([key, value]) => key !== "items" && key !== "count" && value !== undefined);

/** `item` undefined is an empty slot: it has no ID or components, and its count is 0. A string is an unreadable field. */
export function matchesItem(test: ItemTest, item: EquippedItem | undefined): boolean | string {
  if (test.items) {
    if (!item) return false;
    if (item.id === undefined) return "equipped item ID unavailable";
    if (item.id === null || !test.items.includes(item.id)) return false;
  }
  if (test.count !== undefined) {
    const count = item ? item.count : 0;
    if (count === undefined) return "equipped item count unavailable";
    if (!inBounds(count, test.count)) return false;
  }
  if (!testsComponents(test)) return true;
  if (!item) return false;
  const components = item.components;
  if (!components) return "equipped item components unavailable";
  if (test.hasModel && !components.value.has(customModelData)) return false;
  if (test.nameTag !== undefined) {
    const tag = components.value.get(nameTagComponent);
    if (tag?.type !== "string" || tag.value !== test.nameTag) return false;
  }
  if (test.name !== undefined && !matchesName(components.value.get(itemName), test.name)) return false;
  if (test.glint !== undefined) {
    const value = components.value.get(glint);
    if ((value ? value.type === "byte" && value.value !== 0 : item.id != null && glintsByDefault.has(item.id) || undefined) !== test.glint) return false;
  }
  if (test.model && !matchesModel(components.value.get(customModelData), test.model)) return false;
  const data = components.value.get(customData);
  if (test.data !== undefined && !(data && equalNbt(data, dataNbt(test.data)))) return false;
  if (test.dataSubset !== undefined && !(data && matchesNbt(data, dataNbt(test.dataSubset), test.looseLists))) return false;
  if (test.damage !== undefined) {
    const value = components.value.get(damage);
    if (value?.type !== "int" || !inBounds(value.value, test.damage)) return false;
  }
  return true;
}
