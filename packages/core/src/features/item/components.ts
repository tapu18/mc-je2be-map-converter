import type { MappingLookup } from "../../mappings/mappings.ts";
import type { ArgumentValue, ItemBlocks, ItemComponent, ItemPredicateTest } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { glintsByDefault } from "../../runtime/item-predicate.ts";
import { equalNbt } from "../../runtime/nbt-mutation.ts";
import { bannerData, bannerPatterns, bannerTooltip, patternsKey, tooltipKey } from "./banner.ts";
import { BOOK_PAGES, TITLE_BYTES, cutTitle, splitPage } from "./book.ts";
import { bedrockEnchantments } from "./enchantments.ts";
import { NAME_BYTES, cutName, parseText, styledText } from "./name.ts";

// Java item components as a Bedrock stack can hold them (#417, #895). Measured limits: docs/findings/04-Script-API/895-item-components.md.

type Item = Extract<ArgumentValue, {kind: "item"}>;
export interface StackSpec {
  id: string;
  amount: number;
  name?: string;
  lore?: string[];
  /** Bedrock IDs and levels. */
  enchantments?: [string, number][];
  customData?: NbtTag;
  damage?: number;
  /** Loot durability edits in order, expressed as a fraction of the remaining durability. */
  durabilityEdits?: {left: number; add?: true}[];
  unbreakable?: true;
  /** Bedrock block IDs. */
  canBreak?: string[];
  canPlaceOn?: string[];
  /** Original Java components for item conditions and NBT reads. */
  compared?: NbtCompound;
  book?: {title: string; author: string; pages: string[]};
}

const componentKey = (name: string) => name.includes(":") ? name : "minecraft:" + name;
const custom = "minecraft:custom_data", model = "minecraft:custom_model_data", glint = "minecraft:enchantment_glint_override";
const adventure = {"minecraft:can_break": "canBreak", "minecraft:can_place_on": "canPlaceOn"} as const;
/** Only the look or the tooltip changes. */
const appearance = new Set(["dyed_color", "hide_additional_tooltip", "hide_tooltip", "item_model", "rarity", "tooltip_display", "tooltip_style", "trim"].map(key => "minecraft:" + key));
/** The item works differently in Bedrock, but it is still the same item for the map's conditions. */
const effects = new Set(["attribute_modifiers", "consumable", "food", "max_damage", "max_stack_size", "use_cooldown"].map(key => "minecraft:" + key));
const effectPrefix = "アイテムの効果: ";
/** Whether a warning of `stackSpec` is about what the item does, not how it looks. */
export const losesItemEffect = (warning: string): boolean => warning.startsWith(effectPrefix);
/** What Bedrock does not reproduce of one stack. */
export interface Losses {looks: string[]; effects: string[]; /** A frame shows the stack from a structure, which also has the patterns of a banner (#1468). */ framed?: boolean}
const looksPrefix = "アイテムの見た目: ";
/** Whether a warning is one of `lossWarnings`. */
export const isItemLoss = (warning: string): boolean => warning.startsWith(looksPrefix) || losesItemEffect(warning);
/** At most one warning of each kind, as one command can have many components. */
export const lossWarnings = ({looks, effects}: Losses): string[] => [
  ...(looks.length ? [looksPrefix + [...new Set(looks)].join("、")] : []),
  ...(effects.length ? [`${effectPrefix}${[...new Set(effects)].join("、")} は BE で再現しない`] : []),
];

const LORE_LINE = 50, LORE_LINES = 20;

/** The book as Bedrock can hold it, with what differs. Undefined when a page is not static text. */
function bookSpec(value: NbtTag, json: boolean): {book: NonNullable<StackSpec["book"]>; title: string; looks: string[]; clicks: boolean} | undefined {
  if (value.type !== "compound" || [...value.value.keys()].some(k => !["title", "author", "pages", "generation", "resolved"].includes(k))) return;
  const raw = (tag: NbtTag | undefined) => tag?.type === "compound" && tag.value.size === 1 && tag.value.has("raw") ? tag.value.get("raw") : tag;
  const title = raw(value.value.get("title")), author = value.value.get("author"), pages = value.value.get("pages");
  const generation = value.value.get("generation");
  if (title?.type !== "string" || author?.type !== "string" || generation && (generation.type !== "int" || generation.value !== 0)
      || pages && pages.type !== "list") return;
  const styled = pages?.value.map(page => styledText(raw(page)!, json)) ?? [];
  if (!styled.every(page => page !== undefined)) return;
  const split = styled.flatMap(page => splitPage(page.text)), short = cutTitle(title.value);
  if (split.length > BOOK_PAGES) return;
  const notes = [...new Set(styled.flatMap(page => page.notes))], isClick = (note: string) => /'click_?event'/i.test(note);
  const looks = notes.filter(note => !isClick(note)).map(note => "の" + note);
  if (split.length > styled.length) looks.push("のページを BE の上限（UTF-8 で 256 バイト）に合わせて分けた");
  if (short !== title.value) looks.push(`の題を ${TITLE_BYTES} バイトで切った。アイテム名には全体を出す`);
  return {book: {title: short, author: author.value, pages: split}, title: title.value, looks, clicks: notes.some(isClick)};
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
    if (level.type !== "int" || level.value < 0) return;
    // Java before 1.21.5 accepts level 0, which is no enchantment.
    if (level.value) levels.push([id.includes(":") ? id : "minecraft:" + id, level.value]);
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

const bedrockBlockIds = (value: NbtTag, rows: (id: string) => readonly string[] | undefined): string[] | undefined => {
  const lists = adventureBlocks(value)?.map(rows);
  if (lists?.length && lists.every(list => list?.length)) return [...new Set(lists.flatMap(list => list!))];
};
const mappedBlocks = (mappings: Pick<MappingLookup, "placementRows">) => (id: string) => mappings.placementRows(id).map(row => row.bedrock.id);

/** Conversion only: the Bedrock IDs of the blocks in `can_break` or `can_place_on`. The runtime has no full block table. */
export function componentBlocks({key, value}: Pick<ItemComponent, "key" | "value">, mappings: Pick<MappingLookup, "placementRows">): string[] | undefined {
  if (!Object.hasOwn(adventure, key) || !value) return;
  return bedrockBlockIds(value, mappedBlocks(mappings));
}

/** Conversion only: the blocks that `can_break` and `can_place_on` name anywhere in the NBT of a command (#1059). */
export function nbtItemBlocks(tag: NbtTag, mappings: Pick<MappingLookup, "placementRows">): ItemBlocks | undefined {
  const found: Record<string, string[]> = {}, rows = mappedBlocks(mappings);
  const visit = (value: NbtTag): void => {
    if (value.type === "list") value.value.forEach(visit);
    if (value.type !== "compound") return;
    for (const [name, child] of value.value) {
      if (Object.hasOwn(adventure, componentKey(name))) for (const id of adventureBlocks(child) ?? []) {
        const blocks = [...new Set(rows(id))];
        if (blocks.length) found[id] = blocks;
      }
      visit(child);
    }
  };
  visit(tag);
  return Object.keys(found).length ? found : undefined;
}

/** Conversion only: attach the Bedrock IDs of the blocks an item can break or be placed on. */
export function prepareItemBlocks(ir: CommandIR, mappings: Pick<MappingLookup, "placementRows">): void {
  const {name, nodes = []} = ir.command ?? {};
  if (name === "summon") for (const {value} of nodes) {
    const blocks = value?.kind === "nbt" ? nbtItemBlocks(value.value, mappings) : undefined;
    if (value?.kind === "nbt" && blocks) value.bedrockBlocks = blocks;
  }
  if (name === "data" && (nodes[1]?.name === "block" || nodes[1]?.name === "entity")) {
    // The value of a path that ends in the component is the predicate itself.
    const path = nodes[3]?.value, last = path?.kind === "nbtPath" ? path.path.at(-1) : undefined;
    for (const {value} of nodes) {
      if (value?.kind !== "nbt") continue;
      const blocks = nbtItemBlocks(last?.kind === "key" ? nbt.compound({[last.key]: value.value}) : value.value, mappings);
      if (blocks) value.bedrockBlocks = blocks;
    }
  }
  for (const {value} of ir.command?.nodes ?? []) {
    if (value?.kind !== "item") continue;
    for (const component of value.components) {
      const blocks = component.bedrockBlocks ?? componentBlocks(component, mappings);
      if (blocks) component.bedrockBlocks = blocks;
    }
  }
  if (ir.command?.run) prepareItemBlocks(ir.command.run, mappings);
}

const unseen = "の見た目は変わらず、条件で比べる値だけ残る";
/** Fills `spec` from one component. False when this value cannot be represented. */
function applyComponent(spec: StackSpec, {key, value, bedrockBlocks}: ItemComponent & {value: NbtTag}, json: boolean, losses: Losses): boolean {
  const look = (note: string) => { losses.looks.push(`${key} ${note}`); };
  const tooltip = () => { if (value.type === "compound" && hidesTooltip(value)) look("のツールチップの非表示は再現しない"); };
  const compare = (tag: NbtTag) => { (spec.compared ??= nbt.compound({})).value.set(key, tag); };
  switch (key) {
    case "minecraft:custom_name": case "minecraft:item_name": {
      const name = styledText(value, json);
      if (!name) return false;
      const text = cutName(name.text);
      if (key === "minecraft:item_name") compare(parseText(value, json)!);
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
    case "minecraft:enchantments": case "minecraft:stored_enchantments": {
      // Bedrock keeps both kinds in one place. Java uses the stored ones of enchanted books only.
      if (key !== "minecraft:enchantments" && spec.id !== "minecraft:enchanted_book") return false;
      const read = enchantments(value);
      if (!read) return false;
      const {levels, lost} = bedrockEnchantments(spec.id, read.levels);
      spec.enchantments = levels;
      if (lost.length) losses.effects.push(`${key}（${lost.join("、")}）`);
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
      look(unseen);
      return true;
    }
    case glint:
      if (value.type !== "byte") return false;
      compare(value);
      look(unseen);
      return true;
    case "minecraft:written_book_content": {
      const read = spec.id === "minecraft:written_book" ? bookSpec(value, json) : undefined;
      if (!read) return false;
      spec.book = read.book;
      if (read.book.title !== read.title) spec.name ??= cutName(read.title);
      for (const note of read.looks) look(note);
      if (read.clicks) losses.effects.push(`${key}（ページのクリック操作）`);
      return true;
    }
  }
  if (bannerData(spec.id) !== undefined && (key === patternsKey || key === tooltipKey)) {
    // Conditions do not test them, but reads of the whole stack list them (#1468).
    const kept = key === patternsKey ? bannerPatterns(value) : bannerTooltip(value);
    if (!kept) return false;
    compare(kept);
    if (key === patternsKey) {
      if (!losses.framed) look("の柄は、コマンドに値を直接書いて額縁に入れた旗だけに出る");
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

/**
 * The stack that an NBT `components` compound describes, or the component that cannot be represented. `blocks` are the
 * Bedrock blocks of `can_break` and `can_place_on`; `losses` collects the differences, as `stackSpec` reports them.
 */
export function componentStackSpec(id: string, components: NbtCompound, json: boolean, blocks: (id: string) => readonly string[] | undefined, losses: Losses = {looks: [], effects: []}): StackSpec | string {
  const stack: StackSpec = {id, amount: 1};
  for (const [name, value] of components.value) {
    const key = componentKey(name);
    if (key === model && value.type === "int") {
      // Java before 1.21.4 stores one number, which block NBT keeps as written.
      (stack.compared ??= nbt.compound({})).value.set(key, value);
      losses.looks.push(`${key} ${unseen}`);
      continue;
    }
    const bedrockBlocks = Object.hasOwn(adventure, key) ? bedrockBlockIds(value, blocks) : undefined;
    if (!applyComponent(stack, {key, value, removed: false, ...(bedrockBlocks && {bedrockBlocks})}, json, losses)) {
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
