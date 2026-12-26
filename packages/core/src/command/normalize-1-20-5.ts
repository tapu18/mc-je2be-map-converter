import type { NbtCompound, NbtTag } from "../nbt/nbt.ts";
import { readJsonText, readNbtPath, type ArgumentValue, type ItemComponent, type NbtPathNode } from "./arguments.ts";
import { legacyBannerTag } from "../features/item/banner.ts";
import { settleLegacyCount } from "../features/item/legacy-count.ts";
import { VANILLA_ITEM_KEYS } from "./legacy-item-keys.ts";
import { mapSelectorNbt, normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";
import { CommandSyntaxError, StringReader } from "./reader.ts";
import { parseSnbt } from "./snbt.ts";
import { mapTextPaths } from "./text-nbt-paths.ts";

const CUSTOM_DATA = "minecraft:custom_data";
const CUSTOM_MODEL_DATA = "minecraft:custom_model_data";
const CUSTOM_NAME = "minecraft:custom_name";
const LORE = "minecraft:lore";

function customDataProblem(tag: NbtCompound): string | undefined {
  if (!tag.value.size) return "空の旧アイテム tag の有無を保持できない";
  for (const key of tag.value.keys()) {
    if (VANILLA_ITEM_KEYS.has(key)) return `旧アイテム NBT の '${key}' は専用コンポーネントへの変換が必要`;
  }
  return undefined;
}

export function normalizeItemTag(tag: NbtCompound): (ItemComponent & { value: NbtTag })[] | string {
  const model = tag.value.get("CustomModelData");
  const customData: NbtCompound = { type: "compound", value: new Map(tag.value) };
  customData.value.delete("CustomModelData");
  const components: (ItemComponent & { value: NbtTag })[] = [];
  if (model) {
    if (model.type !== "int" || !Number.isInteger(model.value) || model.value < -2147483648 || model.value > 2147483647) {
      return "旧アイテム NBT の CustomModelData を 32 ビット整数として保持できない";
    }
    components.push({ key: CUSTOM_MODEL_DATA, removed: false, value: model });
  }
  if (customData.value.size || !model) {
    const problem = customDataProblem(customData);
    if (problem) return problem;
    components.push({ key: CUSTOM_DATA, removed: false, value: customData });
  }
  return components;
}

const ENTITY_ITEMS = new Set(["Item", "SelectedItem", "item"]);
const ENTITY_ITEM_LISTS = new Set(["Inventory", "EnderItems", "HandItems", "ArmorItems", "Items"]);
const keyNode = (key: string): NbtPathNode => ({ kind: "key", key });
const keyOf = (node: NbtPathNode | undefined): string | undefined => node?.kind === "key" ? node.key : undefined;

function containsTagKey(tag: NbtTag): boolean {
  if (tag.type === "compound") return tag.value.has("tag") || [...tag.value.values()].some(containsTagKey);
  return tag.type === "list" && tag.value.some(containsTagKey);
}

function hasTagPath(path: NbtPathNode[]): boolean {
  return path.some(node => keyOf(node) === "tag" || (node.kind === "filter" && containsTagKey(node.filter)));
}

function stableStackFilter(filter: NbtTag): boolean {
  return filter.type === "compound" && [...filter.value].every(([key, tag]) =>
    (key === "Slot" && tag.type === "byte") || (key === "id" && tag.type === "string"));
}

/**
 * The stack of an item display, whose components the runtime holds as NBT (#890). `item.Count` becomes `item.count`, and
 * the tag's model number and the map's own keys move to their components. Undefined for a path that is not such a stack's.
 */
function normalizeDisplayItemPath(path: NbtPathNode[]): NbtPathNode[] | string | undefined {
  const [root, ...rest] = path;
  if (root?.kind === "filter" && root.compound && !rest.length) {
    const filter = legacyDisplayItem(root.filter);
    return filter === root.filter || containsTagKey(filter) ? undefined : [{ ...root, filter }];
  }
  if (keyOf(root) !== "item") return;
  const [field, key, ...parts] = rest;
  if (keyOf(field) === "Count") return [root!, keyNode("count"), ...rest.slice(1)];
  if (keyOf(field) !== "tag") return;
  const name = keyOf(key);
  if (name === "CustomModelData") return [root!, keyNode("components"), keyNode(CUSTOM_MODEL_DATA), ...parts];
  if (name === undefined || VANILLA_ITEM_KEYS.has(name)) return "旧アイテム tag 全体または専用フィールドを参照する NBT パスを変換できない";
  return [root!, keyNode("components"), keyNode(CUSTOM_DATA), key!, ...parts];
}

/** What a command does at a path it writes: a `data modify` operation, `remove` or `store`, and the value it names. */
interface PathWrite { operation: string; literal?: NbtTag | undefined }

function pathWrite(nodes: ParsedNode[], index: number, owner: string): PathWrite | undefined {
  if (owner === "store") return { operation: "store" };
  if (owner !== "data") return undefined;
  if (nodes[0]?.name === "remove") return { operation: "remove" };
  if (nodes[index]!.name !== "targetPath") return undefined;
  const value = nodes.slice(index + 1).find(node => node.value?.kind === "nbt")?.value;
  return { operation: nodes[index + 1]?.name ?? "", literal: value?.kind === "nbt" ? value.value : undefined };
}

function isJsonText(tag: NbtTag): boolean {
  if (tag.type !== "string") return false;
  const reader = new StringReader(tag.value);
  try {
    readJsonText(reader);
    reader.skipWhitespace();
    return !reader.canRead();
  } catch (error) {
    if (!(error instanceof CommandSyntaxError)) throw error;
    return false;
  }
}

/**
 * The component path of a write below `tag.display`. Java 1.20.4 stores any value there, but 1.20.5 drops a component that
 * is not JSON text and keeps the rest of the stack (measured in versioned-grammar-item-writes.servers.test.ts). A value
 * copied from elsewhere is known only at run time, where the runtime reads it as JSON text.
 */
function displayWritePath(path: NbtPathNode[], { operation, literal }: PathWrite): NbtPathNode[] | string {
  const [field, entry, ...rest] = path;
  const name = keyOf(field) === "Name", lore = keyOf(field) === "Lore";
  if (!name && !lore || rest.length || entry && (name || entry.kind !== "index" && entry.kind !== "all")) {
    return "旧アイテム tag の display は、Name と Lore（行を含む）のほかへの書き込み・削除を変換できない";
  }
  const lines = lore && !entry;
  if (operation !== "remove" && operation !== "set" && !(lines && ["append", "prepend", "insert"].includes(operation))) {
    return "旧アイテム tag の display.Name・Lore に、テキストにならない値を書き込む";
  }
  const texts = !literal ? [] : lines && operation === "set" ? literal.type === "list" ? literal.value : undefined : [literal];
  if (!texts?.every(isJsonText)) return "旧アイテム tag の display.Name・Lore に書き込む値が JSON テキストの文字列ではない";
  return [keyNode(name ? CUSTOM_NAME : LORE), ...(entry ? [entry] : [])];
}

/** The stacks of a root filter `{Item:{…}}` hold `count` from 1.20.5 (#1424). One with `tag` is left to the checks of the path. */
function normalizeRootFilter(path: NbtPathNode[]): NbtPathNode[] {
  const [root, ...rest] = path;
  return root?.kind === "filter" && root.compound && root.filter.type === "compound" && !containsTagKey(root.filter)
    ? [{ ...root, filter: normalizeSelectorStacks(root.filter) }, ...rest] : path;
}

/**
 * `Count` and the filters of the stacks an entity holds, after an optional root filter: `Item.Count`, `SelectedItem.Count`,
 * `Inventory[…].Count` (#1468, #1524). A filter with `tag` is left to the checks of the path.
 */
function normalizeStackPath(path: NbtPathNode[]): NbtPathNode[] {
  const at = path[0]?.kind === "filter" ? 1 : 0, root = keyOf(path[at]) ?? "", list = ENTITY_ITEM_LISTS.has(root);
  if (!list && root !== "Item" && root !== "SelectedItem") return path;
  const stack = at + (list ? 2 : 1);
  if (list && (path[stack - 1] === undefined || path[stack - 1]!.kind === "key")) return path;
  // `SelectedItem{…}.Count` tests the stack before it reads the count.
  const field = path[stack]?.kind === "filter" ? stack + 1 : stack;
  return path.map((node, index) => {
    if (node.kind === "filter" && index >= at && index < field && !containsTagKey(node.filter)) return { ...node, filter: normalizeBlockStacks(node.filter) };
    return index === field && index === path.length - 1 && keyOf(node) === "Count" ? { kind: "key", key: "count", legacyCount: true } : node;
  });
}

function normalizePath(path: NbtPathNode[], source: string | undefined, write: PathWrite | undefined): NbtPathNode[] | string {
  if (source === "entity") path = normalizeStackPath(normalizeRootFilter(path));
  const display = source === "entity" ? normalizeDisplayItemPath(path) : undefined;
  if (display) return display;
  if (source === "storage" || !hasTagPath(path)) return path;
  const root = keyOf(path[0]);
  let tagIndex: number | undefined;
  if (root && source === "entity" && ENTITY_ITEMS.has(root)) tagIndex = 1;
  if (root && (source === "entity" && ENTITY_ITEM_LISTS.has(root) || source === "block" && root === "Items")) {
    const entry = path[1];
    if (entry?.kind === "index" || entry?.kind === "all" || (entry?.kind === "filter" && stableStackFilter(entry.filter))) tagIndex = 2;
  }
  if (tagIndex === undefined || keyOf(path[tagIndex]) !== "tag") {
    return "旧アイテム tag を参照する NBT パスの対象またはフィルタを変換できない";
  }
  const key = keyOf(path[tagIndex + 1]);
  const components = [...path.slice(0, tagIndex), keyNode("components")];
  if (write && key === "display") {
    const display = displayWritePath(path.slice(tagIndex + 2), write);
    return typeof display === "string" ? display : [...components, ...display];
  }
  if (write && key !== undefined && VANILLA_ITEM_KEYS.has(key)) return `旧アイテム tag の '${key}' への書き込み・削除はコンポーネントの検証や生成を伴う`;
  if (key === undefined || VANILLA_ITEM_KEYS.has(key)) return "旧アイテム tag 全体または専用フィールドを参照する NBT パスを変換できない";
  return [...components, keyNode(CUSTOM_DATA), ...path.slice(tagIndex + 1)];
}

/** `Count` became an int `count`. Filters compare tag types, so the number changes type too. */
const stackCount = (tag: NbtTag): NbtTag => tag.type === "byte" ? { type: "int", value: tag.value } : tag;

/**
 * Container and display items as the block NBT projection lists them. A stack whose `tag` cannot be converted, or without items,
 * stays as written. `written` stacks are whole values, not patterns, so that the parts of a banner get their components (#1468).
 */
function normalizeBlockStacks(tag: NbtTag, written = false): NbtTag {
  if (tag.type === "list") return { ...tag, value: tag.value.map(entry => normalizeBlockStacks(entry, written)) };
  if (tag.type !== "compound") return tag;
  const value = new Map([...tag.value].map(([key, child]): [string, NbtTag] => [key, key === "Items" ? normalizeBlockStacks(child, written) : child]));
  const legacy = value.get("tag"), count = value.get("Count");
  if (count && typeof count.value === "number" && count.value <= 0) return tag;
  if (legacy) {
    const id = value.get("id");
    const banner = written && legacy.type === "compound" && id?.type === "string" ? legacyBannerTag(id.value, legacy) : undefined;
    const rest = banner?.rest ?? legacy;
    const components = rest.type !== "compound" ? "旧アイテム tag は compound が必要" : banner && !rest.value.size ? [] : normalizeItemTag(rest);
    if (typeof components === "string") return tag;
    value.delete("tag");
    const converted = new Map([...components.map(({ key, value }): [string, NbtTag] => [key, value]), ...banner?.components ?? []]);
    if (converted.size) value.set("components", { type: "compound", value: converted });
  }
  if (count) {
    value.delete("Count");
    value.set("count", stackCount(count));
  }
  return { type: "compound", value };
}

function legacyEntityItem<T extends NbtTag>(tag: T, key: string, written = false): T | NbtCompound {
  const item = tag.type === "compound" ? tag.value.get(key) : undefined;
  return tag.type === "compound" && item ? { type: "compound", value: new Map([...tag.value, [key, normalizeBlockStacks(item, written)]]) } : tag;
}

/** Convert the `item` of an item display in entity NBT from `{id, Count, tag}`. */
export const legacyDisplayItem = <T extends NbtTag>(tag: T): T | NbtCompound => legacyEntityItem(tag, "item");

const EQUIPMENT_LISTS = new Set(["HandItems", "ArmorItems"]);
const LOADED_LISTS = new Set([...EQUIPMENT_LISTS, "Inventory"]);
/**
 * A stack that Java 1.20.4 loads into an entity: the count is cut to a byte, and without one the stack is empty (#1571).
 * A tag without a conversion stays, as in `normalizeBlockStacks`.
 */
function loadedStack(stack: NbtTag): NbtTag {
  if (stack.type !== "compound") return stack;
  const id = stack.value.get("id"), settled: NbtCompound = { type: "compound", value: new Map(stack.value) };
  settled.value.delete("Count");
  settled.value.delete("count");
  const count = stack.value.get("Count");
  if (count) settled.value.set("count", count);
  if (id?.type !== "string" || !id.value || !settleLegacyCount(settled)) return { type: "compound", value: new Map() };
  return normalizeBlockStacks(settled, true);
}

/** The value of `HandItems`, `ArmorItems` or `Inventory`. An inventory has no empty stacks. */
function loadedList(key: string, list: NbtTag): NbtTag {
  if (list.type !== "list") return list;
  const stacks = list.value.map(loadedStack);
  return { ...list, value: EQUIPMENT_LISTS.has(key) ? stacks : stacks.filter(stack => stack.type !== "compound" || stack.value.size) };
}

/** The lists of stacks in the NBT of a whole entity and of its passengers. */
function loadedLists(tag: NbtTag): NbtTag {
  if (tag.type !== "compound") return tag;
  const value = new Map([...tag.value].map(([key, child]): [string, NbtTag] => [key, LOADED_LISTS.has(key) ? loadedList(key, child)
    : key === "Passengers" && child.type === "list" ? { ...child, value: child.value.map(loadedLists) } : child]));
  return [...value].some(([key, child]) => child !== tag.value.get(key)) ? { type: "compound", value } : tag;
}

const SELECTOR_ITEMS = new Set(["Item", "SelectedItem", "Inventory"]);
/** Carried and dropped stacks of `nbt=`. One with CustomModelData stays as written: later versions store other types for it. */
function normalizeSelectorStacks(pattern: NbtCompound): NbtCompound {
  if (![...SELECTOR_ITEMS].some(key => pattern.value.has(key))) return pattern;
  const convert = (stack: NbtTag): NbtTag => {
    if (stack.type === "list") return { ...stack, value: stack.value.map(convert) };
    const tag = stack.type === "compound" ? stack.value.get("tag") : undefined;
    return tag?.type === "compound" && tag.value.has("CustomModelData") ? stack : normalizeBlockStacks(stack);
  };
  return { type: "compound", value: new Map([...pattern.value].map(([key, tag]) => [key, SELECTOR_ITEMS.has(key) ? convert(tag) : tag])) };
}

/** `Items[…].Count` of a container. */
function normalizeBlockPath(path: NbtPathNode[]): NbtPathNode[] {
  return path.map((node, index) => node.kind === "filter" ? { ...node, filter: normalizeBlockStacks(node.filter) as NbtCompound }
    : index === 2 && keyOf(node) === "Count" && keyOf(path[0]) === "Items" ? { kind: "key", key: "count", legacyCount: true } : node);
}

// JSON ops can preserve strings and booleans (NBT bytes 0/1) without coercing
// the numeric width or losing the distinction between a typed array and a list.
function jsonCustomData(tag: NbtTag): boolean {
  if (tag.type === "compound") return [...tag.value.values()].every(jsonCustomData);
  return tag.type === "string" || (tag.type === "byte" && (tag.value === 0 || tag.value === 1));
}

function normalizeHover(hover: NbtCompound): NbtCompound | string {
  const action = hover.value.get("action")?.value;
  const contents = hover.value.get("contents");
  if (action === "show_text") return normalizeTextFields(hover, ["contents", "value"]);
  if (action === "show_entity" && contents?.type === "compound") {
    const entity = normalizeTextFields(contents, ["name"]);
    if (typeof entity === "string") return entity;
    return { type: "compound", value: new Map(hover.value).set("contents", entity) };
  }
  if (action !== "show_item") return hover;
  if (hover.value.has("value")) return "show_item の旧 value 形式を変換できない";
  if (contents?.type !== "compound") return hover;
  if (contents.value.has("components")) return "旧 show_item の components は版によって解釈が異なる";
  const legacy = contents.value.get("tag");
  if (!legacy) return hover;
  if (legacy.type !== "string") return "show_item の旧 tag に SNBT 文字列が必要";
  const tag = parseSnbt(legacy.value, "json");
  if (tag.type !== "compound") return "show_item の旧 tag に SNBT 複合タグが必要";
  const problem = customDataProblem(tag);
  if (problem) return problem;
  if (!jsonCustomData(tag)) return "show_item の旧 tag の NBT 型を JSON で保持できない";
  const count = contents.value.get("count");
  if (count && (count.type !== "int" || count.value < 1 || count.value > 99)) return "show_item の個数を保持できない";
  const item = new Map(contents.value);
  item.delete("tag");
  item.set("components", { type: "compound", value: new Map([[CUSTOM_DATA, tag]]) });
  return { type: "compound", value: new Map(hover.value).set("contents", { type: "compound", value: item }) };
}

function normalizeTextFields(tag: NbtCompound, keys: string[]): NbtCompound | string {
  const value = new Map(tag.value);
  for (const key of keys) {
    const child = value.get(key);
    if (!child) continue;
    const converted = normalizeText(child);
    if (typeof converted === "string") return converted;
    value.set(key, converted);
  }
  return { type: "compound", value };
}

function normalizeText(tag: NbtTag): NbtTag | string {
  if (tag.type === "list") {
    const value: NbtTag[] = [];
    for (const child of tag.value) {
      // readJsonText wraps non-compound entries of heterogeneous lists with the empty key.
      const converted = child.type === "compound" && child.value.size === 1 && child.value.has("")
        ? normalizeTextFields(child, [""]) : normalizeText(child);
      if (typeof converted === "string") return converted;
      value.push(converted);
    }
    return { ...tag, value };
  }
  if (tag.type !== "compound") return tag;
  const nbt = tag.value.get("nbt");
  if (nbt?.type === "string" && (tag.value.has("entity") || tag.value.has("block")) &&
    hasTagPath(readNbtPath(new StringReader(nbt.value)))) return "JSON テキスト内の旧アイテム tag 参照を変換できない";
  const converted = normalizeTextFields(tag, ["extra", "with", "separator"]);
  if (typeof converted === "string") return converted;
  const hover = converted.value.get("hoverEvent");
  if (hover?.type !== "compound") return converted;
  const migrated = normalizeHover(hover);
  if (typeof migrated === "string") return migrated;
  converted.value.set("hoverEvent", migrated);
  return converted;
}

/**
 * The stack of an `item` particle. It is only displayed, so a tag without a conversion stays as written instead of
 * rejecting the line, which would drop the whole function (#1158). 1.20.5 ignores that field.
 */
function normalizeParticleItem(value: Extract<ArgumentValue, { kind: "particle" }>): ArgumentValue | undefined {
  const options = value.options?.type === "compound" ? value.options : undefined;
  const item = value.id === "minecraft:item" ? options?.value.get("item") : undefined;
  const converted = item && normalizeBlockStacks(item);
  return converted && converted !== item
    ? { ...value, options: { type: "compound", value: new Map([...options!.value, ["item", converted]]) } } : undefined;
}

/** A path into an entity or a block that a text shows. One that refers to `tag` was rejected before. */
function normalizeTextPath(path: NbtPathNode[], source: "entity" | "block"): NbtPathNode[] {
  if (source === "block") return normalizeBlockPath(path);
  const converted = normalizePath(path, source, undefined);
  if (typeof converted === "string") return path;
  // `item.Count` of a display is not marked in commands, where only its number matters.
  return keyOf(path.at(-1)) === "Count" && keyOf(converted.at(-1)) === "count" ? [...converted.slice(0, -1), { kind: "key", key: "count", legacyCount: true }] : converted;
}

/** The effects of a cloud, which became `potion_contents` (#1668). Java before 1.20.5 ignores that key. */
function cloudContents(cloud: NbtTag): NbtTag {
  if (cloud.type !== "compound") return cloud;
  const value = new Map(cloud.value), contents = new Map<string, NbtTag>();
  value.delete("potion_contents");
  for (const [key, name] of [["Potion", "potion"], ["Color", "custom_color"], ["effects", "custom_effects"]] as const) {
    const child = value.get(key);
    if (!child) continue;
    value.delete(key);
    if (key !== "Potion" || child.type === "string" && !/^(?:(?:minecraft:)?empty)?$/.test(child.value)) contents.set(name, child);
  }
  if (contents.size) value.set("potion_contents", { type: "compound", value: contents });
  return { type: "compound", value };
}

function normalizeValue(nodes: ParsedNode[], index: number, owner: string): ArgumentValue | string | undefined {
  const node = nodes[index]!;
  const value = node.value;
  if ((value?.kind === "item" || value?.kind === "itemPredicate") && value.legacyTag) {
    const { kind, id, tag, legacyTag } = value;
    const components = normalizeItemTag(legacyTag);
    if (typeof components === "string") return components;
    return kind === "item"
      ? { kind, id, tag, components }
      : { kind, id, tag, alternatives: [components.map(({ key, value }) =>
        ({ key, value, negated: false, op: key === CUSTOM_DATA ? "~" : "=" }))] };
  }
  if (value?.kind === "particle") return normalizeParticleItem(value);
  if (value?.kind === "selector") return mapSelectorNbt(value, normalizeSelectorStacks);
  if (value?.kind === "nbtPath") {
    // The source literal precedes the single block position, entity or storage ID argument.
    const source = nodes[index - 2]?.name;
    const path = normalizePath(value.path, source, pathWrite(nodes, index, owner));
    return typeof path === "string" ? path : { ...value, path: source === "block" ? normalizeBlockPath(path) : path };
  }
  const summoned = owner === "summon" && nodes[0]?.value?.kind === "resource" ? nodes[0].value.id : undefined;
  if (value?.kind === "nbt" && summoned === "minecraft:area_effect_cloud") return { ...value, value: cloudContents(value.value) };
  if (value?.kind === "nbt" && (owner === "summon" || owner === "data" && nodes[1]?.name === "entity")) {
    const path = owner === "data" && nodes[0]?.name === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
    const root = path.length === 1 ? keyOf(path[0]) : undefined, list = keyOf(path[0]) ?? "";
    // A value that replaces a list or one of its slots is loaded as a whole. Other operations can hold parts of a stack.
    if (nodes[4]?.name === "set" && LOADED_LISTS.has(list) && (path.length === 1 || path.length === 2 && EQUIPMENT_LISTS.has(list) && path[1]!.kind !== "key")) {
      return { ...value, value: path.length === 1 ? loadedList(list, value.value) : loadedStack(value.value) };
    }
    const whole = !path.length || path.length === 1 && path[0]!.kind === "filter";
    // `item` of an item display, `Item` of a dropped item or an item frame (#1417), and whole lists of stacks or one of their stacks (#1524).
    const listed = ENTITY_ITEM_LISTS.has(list) && (path.length === 1 || path.length === 2 && path[1]!.kind !== "key");
    const stack = root === "item" || root === "Item" || listed ? normalizeBlockStacks(value.value, true)
      : owner === "data" && whole ? loadedLists(legacyEntityItem(legacyDisplayItem(value.value), "Item", true))
      : owner === "summon" ? loadedLists(legacyDisplayItem(value.value)) : legacyDisplayItem(value.value);
    return stack === value.value ? undefined : { ...value, value: stack };
  }
  // `data merge|modify block` and the stacks `setblock` writes.
  if (value?.kind === "nbt" && owner === "data" && nodes[1]?.name === "block") return { ...value, value: normalizeBlockStacks(value.value, true) };
  if (value?.kind === "block" && value.nbt?.type === "compound" && value.nbt.value.has("Items")) {
    return { ...value, nbt: normalizeBlockStacks(value.nbt, owner === "setblock") as NbtCompound };
  }
  if (value?.kind === "text" && value.format === "json") {
    try {
      const text = normalizeText(value.value);
      return typeof text === "string" ? text : { ...value, value: mapTextPaths(text, normalizeTextPath) };
    } catch (error) {
      if (!(error instanceof CommandSyntaxError)) throw error;
      return `JSON テキスト内の旧 NBT を解析できない（${error.message}）`;
    }
  }
  return undefined;
}

const ATTRIBUTE_OPERATIONS = new Map([["add", "add_value"], ["multiply_base", "add_multiplied_base"], ["multiply", "add_multiplied_total"]]);

/** `attribute` の演算名と、馬のジャンプ力の属性 ID。`modifier add` の `add` は演算名ではない。 */
function normalizeAttribute(ir: CommandIR): CommandIR {
  const command = ir.command;
  if (!command) return ir;
  const nodes = command.name !== "attribute" ? command.nodes : command.nodes.map((node, index): ParsedNode => {
    const operation = node.kind === "literal" && command.nodes[index - 1]?.kind === "argument" && command.nodes[index - 1]!.name === "value"
      ? ATTRIBUTE_OPERATIONS.get(node.name) : undefined;
    if (operation) return { ...node, name: operation };
    return node.name === "attribute" && node.value?.kind === "resource" && node.value.id === "minecraft:horse.jump_strength"
      ? { ...node, value: { ...node.value, id: "minecraft:generic.jump_strength" } } : node;
  });
  return { ...ir, command: { ...command, nodes, ...(command.run ? { run: normalizeAttribute(command.run) } : {}) } };
}

/** Java 1.20.4 → 1.20.5. 元のコマンド文字列と診断位置を保持する。 */
export function normalize1_20_5ItemsAndText(ir: CommandIR): CommandNormalization {
  return normalizeArguments(normalizeAttribute(ir), normalizeValue);
}
