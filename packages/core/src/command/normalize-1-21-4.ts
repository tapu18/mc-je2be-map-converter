import type { NbtCompound, NbtTag } from "../nbt/nbt.ts";
import type { ArgumentValue, ItemComponent, ItemPredicateTest, NbtPathNode } from "./arguments.ts";
import { normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";

export function normalizeModelData<T extends ItemComponent | ItemPredicateTest>(entry: T): T | string {
  if (entry.key !== "minecraft:custom_model_data" || ("negated" in entry && entry.op !== "=") || !entry.value) return entry;
  const old = entry.value;
  const n = old.value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < -2147483648 || n > 2147483647 || Math.fround(n) !== n) {
    return "custom_model_data の整数を float に正確に変換できない";
  }
  if ("negated" in entry && (Math.fround(n - 1) === n || Math.fround(n + 1) === n)) {
    return "custom_model_data 述語の隣接する整数が同じ float になる";
  }
  const floats: NbtTag = { type: "list", elementType: "float", value: [{ type: "float", value: n }] };
  return { ...entry, value: { type: "compound", value: new Map([["floats", floats]]) } };
}

function convertEntries<T>(entries: T[], apply: (entry: T) => T | string): T[] | string {
  const result: T[] = [];
  for (const entry of entries) {
    const converted = apply(entry);
    if (typeof converted === "string") return converted;
    result.push(converted);
  }
  return result;
}

function normalizeItem(value: ArgumentValue | undefined): ArgumentValue | string | undefined {
  if (value?.kind === "item") {
    const components = convertEntries(value.components, normalizeModelData);
    return typeof components === "string" ? components : { ...value, components };
  }
  if (value?.kind === "itemPredicate") {
    const alternatives = convertEntries(value.alternatives, group => convertEntries(group, normalizeModelData));
    return typeof alternatives === "string" ? alternatives : { ...value, alternatives };
  }
  return value;
}

const MODEL_DATA = new Set(["minecraft:custom_model_data", "custom_model_data"]);
const keyOf = (node: NbtPathNode | undefined) => node?.kind === "key" ? node.key : undefined;

/** The model number of a stack held as NBT. A value that cannot be converted stays, and is then not shown as a model. */
function modelNumber(tag: NbtTag): NbtTag {
  const entry = normalizeModelData<ItemComponent>({ key: "minecraft:custom_model_data", removed: false, value: tag });
  return typeof entry === "string" ? tag : entry.value!;
}

function normalizeStack(tag: NbtTag): NbtTag {
  const components = tag.type === "compound" ? tag.value.get("components") : undefined;
  if (tag.type !== "compound" || components?.type !== "compound" || ![...MODEL_DATA].some(key => components.value.has(key))) return tag;
  const value = new Map([...components.value].map(([key, data]): [string, NbtTag] => [key, MODEL_DATA.has(key) ? modelNumber(data) : data]));
  return { type: "compound", value: new Map([...tag.value, ["components", { type: "compound", value }]]) };
}

/** The model numbers of the stacks a root filter compares (#1424). */
function normalizeFilterStacks(filter: NbtCompound): NbtCompound {
  const convert = (tag: NbtTag): NbtTag => tag.type === "list" ? { ...tag, value: tag.value.map(normalizeStack) } : normalizeStack(tag);
  return { type: "compound", value: new Map([...legacyDisplayModelData(filter).value].map(([key, tag]) =>
    [key, ["Item", "SelectedItem", "Inventory"].includes(key) ? convert(tag) : tag])) };
}

/** Convert the model number in the `item` of an item display in entity NBT. */
export function legacyDisplayModelData<T extends NbtTag>(tag: T): T | NbtCompound {
  const item = tag.type === "compound" ? tag.value.get("item") : undefined;
  return tag.type === "compound" && item ? { type: "compound", value: new Map([...tag.value, ["item", normalizeStack(item)]]) } : tag;
}

const isModelPath = (path: readonly NbtPathNode[]) =>
  keyOf(path[0]) === "item" && keyOf(path[1]) === "components" && path.length === 3 && MODEL_DATA.has(keyOf(path[2]) ?? "");

/** The `item` of item displays in entity NBT (#890): whole stacks, root filters and the number itself. */
function normalizeDisplayItem(nodes: ParsedNode[], index: number, owner: string): ArgumentValue | string | undefined {
  const value = nodes[index]?.value;
  if (value?.kind === "nbtPath" && nodes[index - 2]?.name === "entity") {
    const [root, ...rest] = value.path;
    if (root?.kind === "filter" && root.compound) return { ...value, path: [{ ...root, filter: root.filter.type === "compound" ? normalizeFilterStacks(root.filter) : root.filter }, ...rest] };
    if (!isModelPath(value.path)) return;
    const target = nodes[index]!.name === "targetPath";
    if (target ? !nodes.some(node => node.value?.kind === "nbt") : owner === "store") return "custom_model_data に入れる値が静的に決まらない";
    if (target || nodes[0]?.name === "remove") return;
    return { ...value, path: [...value.path, { kind: "key", key: "floats" }, { kind: "index", index: 0 }] };
  }
  if (value?.kind !== "nbt" || owner !== "summon" && (owner !== "data" || nodes[1]?.name !== "entity")) return;
  const path = owner === "data" && nodes[0]?.name === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
  const converted = isModelPath(path) ? modelNumber(value.value)
    : keyOf(path[0]) === "item" && path.length === 1 ? normalizeStack(value.value) : legacyDisplayModelData(value.value);
  return { ...value, value: converted };
}

/** 1.21.3 → 1.21.4: Integer model data on item arguments becomes the first element of floats. */
export function normalize1_21_4CustomModelData(ir: CommandIR): CommandNormalization {
  return normalizeArguments(ir, (nodes, index, owner) => normalizeDisplayItem(nodes, index, owner) ?? normalizeItem(nodes[index]?.value));
}
