import type { MappingLookup } from "../../mappings/mappings.ts";
import { readJsonText, type ArgumentValue, type ItemComponent, type ItemPredicateTest } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import { StringReader } from "../../command/reader.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { glintsByDefault } from "../../runtime/item-predicate.ts";
import { equalNbt } from "../../runtime/nbt-mutation.ts";
import { toRawText } from "../text/rawtext.ts";

// Java item components as a Bedrock stack can hold them (#417, #895). Measured limits: docs/findings/04-Script-API/895-item-components.md.

type Item = Extract<ArgumentValue, {kind: "item"}>;
export interface StackSpec {
  id: string;
  amount: number;
  name?: string;
  lore?: string[];
  enchantments?: [string, number][];
  customData?: NbtTag;
  damage?: number;
  unbreakable?: true;
  /** Bedrock block IDs. */
  canBreak?: string[];
  canPlaceOn?: string[];
  /** Set by block NBT only (#889), which fails on stacks that cannot store it. */
  customModelData?: NbtTag;
  /**
   * Set by `give` and `item` only: components that Bedrock does not show but item conditions compare. A stack that cannot
   * store custom data is delivered without them; the conversion warns about each one.
   */
  compared?: NbtCompound;
  book?: {title: string; author: string; pages: string[]};
}

const custom = "minecraft:custom_data", model = "minecraft:custom_model_data", glint = "minecraft:enchantment_glint_override";
const adventure = {"minecraft:can_break": "canBreak", "minecraft:can_place_on": "canPlaceOn"} as const;
/** Only the look or the tooltip changes. */
const appearance = new Set(["item_model", "rarity", "tooltip_display", "tooltip_style"].map(key => "minecraft:" + key));
/** The item works differently in Bedrock, but it is still the same item for the map's conditions. */
const effects = new Set(["attribute_modifiers", "consumable", "food", "max_damage", "max_stack_size", "use_cooldown"].map(key => "minecraft:" + key));
const effectPrefix = "アイテムの効果: ";
/** Whether a warning of `stackSpec` is about what the item does, not how it looks. */
export const losesItemEffect = (warning: string): boolean => warning.startsWith(effectPrefix);
/** What Bedrock does not reproduce of one stack. */
interface Losses {looks: string[]; effects: string[]}
/** At most one warning of each kind, as one command can have many components. */
const lossWarnings = ({looks, effects}: Losses): string[] => [
  ...(looks.length ? [`アイテムの見た目: ${looks.join("、")}`] : []), ...(effects.length ? [`${effectPrefix}${effects.join("、")} は BE で再現しない`] : []),
];

const NAME_BYTES = 255, LORE_LINE = 50, LORE_LINES = 20;
const utf8Length = (char: string) => { const code = char.codePointAt(0)!; return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4; };
function cutName(name: string): string {
  let bytes = 0, kept = "";
  for (const char of name) {
    if ((bytes += utf8Length(char)) > NAME_BYTES) break;
    kept += char;
  }
  return kept;
}

export function parseText(value: NbtTag, json: boolean): NbtTag | undefined {
  if (!json || value.type !== "string") return value;
  const reader = new StringReader(value.value);
  try {
    const parsed = readJsonText(reader);
    reader.skipWhitespace();
    return reader.canRead() ? undefined : parsed;
  } catch { return; }
}

/** Text with Bedrock format codes, and how it differs from the Java text. Undefined when it is not static text. */
function styledText(value: NbtTag, json: boolean): {text: string; notes: string[]} | undefined {
  const parsed = parseText(value, json);
  if (!parsed) return;
  const {rawtext, issues} = toRawText(parsed, {selector: () => ({ok: false, message: "動的なセレクタ"})});
  if (issues.some(issue => issue.severity === "unsupported")
    || !rawtext.rawtext.every(part => part.text !== undefined && Object.keys(part).length === 1)) return;
  const text = rawtext.rawtext.map(part => part.text).join(""), notes = issues.map(issue => issue.message);
  // BE treats these two Java format codes as colors.
  const plain = text.replace(/§[mn]/g, "");
  if (plain !== text) notes.push("取り消し線・下線を落とした");
  return {text: plain, notes};
}

/** Book pages keep their click actions and styles exactly or not at all. */
function exactText(value: NbtTag, json: boolean): string | undefined {
  const styled = styledText(value, json);
  return styled?.notes.length ? undefined : styled?.text;
}

function bookSpec(value: NbtTag, json: boolean): StackSpec["book"] {
  if (value.type !== "compound" || [...value.value.keys()].some(k => !["title", "author", "pages", "generation", "resolved"].includes(k))) return;
  const raw = (tag: NbtTag | undefined) => tag?.type === "compound" && tag.value.size === 1 && tag.value.has("raw") ? tag.value.get("raw") : tag;
  const title = raw(value.value.get("title")), author = value.value.get("author"), pages = value.value.get("pages");
  const generation = value.value.get("generation");
  if (title?.type !== "string" || title.value.length < 1 || title.value.length > 16 || author?.type !== "string"
      || generation && (generation.type !== "int" || generation.value !== 0)
      || pages && (pages.type !== "list" || pages.value.length > 50)) return;
  const strings = pages?.value.map(page => exactText(raw(page)!, json)) ?? [];
  if (strings.every((page): page is string => page !== undefined && page.length <= 256)) {
    return {title: title.value, author: author.value, pages: strings};
  }
}

const hidesTooltip = (value: NbtCompound): boolean => {
  const shown = value.value.get("show_in_tooltip");
  return shown?.type === "byte" && !shown.value;
};

function enchantments(value: NbtTag): {levels: [string, number][]; hidden: boolean} | undefined {
  if (value.type !== "compound") return;
  let hidden = false;
  if (value.value.has("levels")) {
    if ([...value.value.keys()].some(k => k !== "levels" && k !== "show_in_tooltip")) return;
    hidden = hidesTooltip(value);
    value = value.value.get("levels")!;
    if (value.type !== "compound") return;
  }
  const levels: [string, number][] = [];
  for (const [id, level] of value.value) {
    if (level.type !== "int" || level.value < 1) return;
    levels.push([id.includes(":") ? id : "minecraft:" + id, level.value]);
  }
  return {levels, hidden};
}

const modelLists = {floats: "float", flags: "byte", strings: "string", colors: "int"} as const;
/** Java reads any number as the element type of its list and leaves out empty lists. */
export function canonicalModelData(value: NbtTag | undefined): NbtCompound | undefined {
  if (value?.type !== "compound" || [...value.value.keys()].some(name => !Object.hasOwn(modelLists, name))) return;
  const result = nbt.compound({});
  for (const [name, type] of Object.entries(modelLists)) {
    const list = value.value.get(name);
    if (!list) continue;
    if (list.type !== "list") return;
    const entries: NbtTag[] = [];
    for (const tag of list.value) {
      // SNBT wraps the entries of a list with mixed number types, such as [1, 2.5].
      const {value: entry} = tag.type === "compound" && tag.value.size === 1 && tag.value.get("") || tag;
      if (type === "string" ? typeof entry !== "string" : typeof entry !== "number") return;
      if (typeof entry === "string") entries.push(nbt.string(entry));
      else if (typeof entry === "number") {
        if (type === "int" && !Number.isInteger(entry)) return;
        entries.push({type, value: type === "float" ? Math.fround(entry) : type === "byte" ? Number(entry !== 0) : entry} as NbtTag);
      }
    }
    if (entries.length) result.value.set(name, nbt.list(type, entries));
  }
  return result;
}

/** The block IDs of `can_break` or `can_place_on`, or undefined when a predicate tests more than block IDs. */
function adventureBlocks(value: NbtTag): string[] | undefined {
  const wrapped = value.type === "compound" ? value.value.get("predicates") : undefined;
  const list = wrapped?.type === "list" && [...(value as NbtCompound).value.keys()].every(key => key === "predicates" || key === "show_in_tooltip") ? wrapped : value;
  const ids: string[] = [];
  for (const predicate of list.type === "list" ? list.value : [list]) {
    if (predicate.type !== "compound") return;
    const blocks = predicate.value.get("blocks");
    if (!blocks || [...predicate.value.keys()].some(key => key !== "blocks" && key !== "show_in_tooltip")) return;
    for (const block of blocks.type === "list" ? blocks.value : [blocks]) {
      if (block.type !== "string" || block.value.startsWith("#")) return;
      ids.push(block.value.includes(":") ? block.value : "minecraft:" + block.value);
    }
  }
  return ids;
}

/** Conversion only: the Bedrock IDs of the blocks in `can_break` or `can_place_on`. The runtime has no full block table. */
export function componentBlocks({key, value}: Pick<ItemComponent, "key" | "value">, mappings: Pick<MappingLookup, "placementRows">): string[] | undefined {
  if (!Object.hasOwn(adventure, key) || !value) return;
  const rows = adventureBlocks(value)?.map(id => mappings.placementRows(id));
  if (rows?.length && rows.every(list => list.length)) return [...new Set(rows.flat().map(row => row.bedrock.id))];
}

/** Conversion only: attach the Bedrock IDs of the blocks an item can break or be placed on. */
export function prepareItemBlocks(ir: CommandIR, mappings: Pick<MappingLookup, "placementRows">): void {
  for (const {value} of ir.command?.nodes ?? []) {
    if (value?.kind !== "item") continue;
    for (const component of value.components) {
      const blocks = component.bedrockBlocks ?? componentBlocks(component, mappings);
      if (blocks) component.bedrockBlocks = blocks;
    }
  }
  if (ir.command?.run) prepareItemBlocks(ir.command.run, mappings);
}

/** Fills `spec` from one component. False when this value cannot be represented. */
function applyComponent(spec: StackSpec, {key, value, bedrockBlocks}: ItemComponent & {value: NbtTag}, json: boolean, losses: Losses): boolean {
  const look = (note: string) => { losses.looks.push(`${key} ${note}`); };
  const tooltip = () => { if (value.type === "compound" && hidesTooltip(value)) look("のツールチップの非表示は再現しない"); };
  const compare = (tag: NbtTag) => {
    (spec.compared ??= nbt.compound({})).value.set(key, tag);
    look("は見えず、条件で比べる値も積み重ならないアイテムにだけ残る");
  };
  switch (key) {
    case "minecraft:custom_name": case "minecraft:item_name": {
      const name = styledText(value, json);
      if (!name) return false;
      const text = cutName(name.text);
      if (key === "minecraft:item_name") (spec.compared ??= nbt.compound({})).value.set(key, parseText(value, json)!);
      // Java shows item_name only without a custom_name.
      if (key === "minecraft:custom_name" || spec.name === undefined) spec.name = text;
      for (const note of name.notes) look(`の${note}`);
      if (!text) look("の空の名前の代わりに、BE は元の名前を表示する");
      else if (text !== name.text) look(`を ${NAME_BYTES} バイトで切った`);
      return true;
    }
    case "minecraft:lore": {
      const lines = value.type === "list" && value.value.map(line => styledText(line, json));
      if (!lines || !lines.every(line => line !== undefined)) return false;
      spec.lore = lines.map(line => line.text);
      for (const note of new Set(lines.flatMap(line => line.notes))) look(`の${note}`);
      if (lines.length > LORE_LINES || lines.some(line => line.text.length > LORE_LINE)) {
        look(`が API の文書にある上限（${LORE_LINES} 行、1 行 ${LORE_LINE} 文字）を超え、表示は確認していない`);
      }
      return true;
    }
    case "minecraft:enchantments": {
      const read = enchantments(value);
      if (!read) return false;
      spec.enchantments = read.levels;
      tooltip();
      return true;
    }
    case custom:
      if (value.type !== "compound") return false;
      spec.customData = value;
      return true;
    case "minecraft:damage":
      if (value.type !== "int" || value.value < 0) return false;
      spec.damage = value.value;
      return true;
    case "minecraft:unbreakable":
      if (value.type !== "compound") return false;
      spec.unbreakable = true;
      tooltip();
      return true;
    case "minecraft:can_break": case "minecraft:can_place_on":
      if (!bedrockBlocks) return false;
      spec[adventure[key]] = bedrockBlocks;
      tooltip();
      return true;
    case model: {
      const data = canonicalModelData(value);
      if (!data) return false;
      compare(data);
      return true;
    }
    case glint:
      if (value.type !== "byte") return false;
      compare(value);
      return true;
    case "minecraft:written_book_content": {
      const book = spec.id === "minecraft:written_book" ? bookSpec(value, json) : undefined;
      if (!book) return false;
      spec.book = book;
      return true;
    }
  }
  if (appearance.has(key)) look("は BE で再現しない");
  else if (effects.has(key)) losses.effects.push(key);
  else return false;
  return true;
}

/** The stack that `give` and `item` create, with the differences to report, or the component that cannot be represented. */
export function stackSpec(item: Item, amount: number, json: boolean): {stack: StackSpec; warnings: string[]} | string {
  if (item.legacyTag || item.id === "minecraft:air" && item.components.length) return "未対応のアイテム NBT";
  const stack: StackSpec = {id: item.id, amount};
  const losses: Losses = {looks: [], effects: []};
  const seen = new Set<string>();
  for (const component of item.components) {
    const {key, value, removed} = component;
    if (removed || !value || seen.has(key)) return `アイテムのコンポーネント ${key} の除去・重複は未対応`;
    seen.add(key);
    if (!applyComponent(stack, {...component, value}, json, losses)) return `アイテムのコンポーネント ${key} をこの値で再現できない`;
  }
  return {stack, warnings: lossWarnings(losses)};
}

const blockNbtComponents = new Set(["custom_name", "lore", "enchantments", "custom_data", "written_book_content", "damage"].map(key => "minecraft:" + key));
/** The stack that an NBT `components` compound describes, or the component that cannot be represented exactly. */
export function componentStackSpec(id: string, amount: number, components: NbtCompound, json: boolean): StackSpec | string {
  const stack: StackSpec = {id, amount};
  for (const [name, value] of components.value) {
    const key = name.includes(":") ? name : "minecraft:" + name;
    const losses: Losses = {looks: [], effects: []};
    if (key === model) stack.customModelData = value;
    else if (!blockNbtComponents.has(key) || !applyComponent(stack, {key, value, removed: false}, json, losses) || losses.looks.length) {
      return `アイテムのコンポーネント ${key} をこの値で再現できない`;
    }
  }
  return stack;
}

/** Whether a condition tests a component that the runtime keeps for conditions, in a form it can compare. */
export function comparesStoredComponent({key, op, value}: ItemPredicateTest): boolean {
  if (key === model) return !op || op === "=" && canonicalModelData(value) !== undefined;
  return key === glint && (!op || op === "=" && value?.type === "byte");
}

/** Whether a stored component satisfies `[key]` or `[key=value]`. Some items have a glint without storing one. */
export function matchesStoredComponent({key, value}: ItemPredicateTest, stored: NbtTag | undefined, id: string): boolean {
  if (key === model) {
    const actual = canonicalModelData(stored);
    return !!actual && (!value || equalNbt(actual, canonicalModelData(value)!));
  }
  const actual = stored ?? (glintsByDefault.has(id) ? nbt.byte(1) : undefined);
  return !!actual && (!value || equalNbt(actual, value));
}
