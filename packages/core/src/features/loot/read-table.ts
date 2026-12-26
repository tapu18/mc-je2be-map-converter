import { serializeStorage } from "../../command/ir-codec.ts";
import { isEarlierJavaRelease } from "../../command/java-release.ts";
import { normalizeModelData } from "../../command/normalize-1-21-4.ts";
import { lenientText, readsLenientText } from "../../command/lenient-text.ts";
import { upgrade1_20_2ItemTag } from "../../command/normalize-1-20-2.ts";
import { upgrade1_20_3ItemTag } from "../../command/normalize-1-20-3.ts";
import { currentId } from "../../command/renamed-ids.ts";
import type { ItemComponent } from "../../command/arguments.ts";
import { nbtList, parseSnbt } from "../../command/snbt.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { number, object, resourceId } from "../../runtime/predicate-json.ts";
import { predicateProblems, readPredicate, type Predicate } from "../../runtime/predicates.ts";
import { componentBlocks, stackSpec } from "../item/components.ts";
import { parseText } from "../item/name.ts";
import { legacyParts } from "./legacy-tag.ts";
import type { ListMode, LootEntry, LootFraction, LootFunction, LootNumber, LootPool, LootTable } from "./table.ts";

/** Entry types and functions the runtime evaluates. */
export const runtimeLootEntries = ["item", "empty", "loot_table", "alternatives", "group", "sequence"] as const;
export const runtimeLootFunctions = [
  "set_count", "set_components", "set_custom_data", "set_name", "set_lore", "set_nbt", "set_written_book_pages", "set_enchantments", "set_damage",
  "set_custom_model_data", "apply_bonus", "explosion_decay", "enchanted_count_increase",
] as const;
/** Functions that change nothing for `loot … loot`, which has no tool, explosion or attacker (measured on Java 26.3, #1012). */
const inertFunctions = new Set(["apply_bonus", "explosion_decay", "enchanted_count_increase"].map(name => "minecraft:" + name));
/** What these conditions are for `loot … loot`, which has no killer, tool or explosion (measured on Java 26.3, #894). */
const fixedConditions: Record<string, boolean> = {"minecraft:killed_by_player": false, "minecraft:match_tool": false, "minecraft:survives_explosion": true};

export interface LootTableReading {
  /** Undefined when Java does not load the file either. */
  table?: LootTable;
  /** Parts that are left out, or that fail the command when chosen. */
  problems: string[];
  /** What Bedrock does not reproduce of the delivered items, as `stackSpec` words it. */
  warnings: string[];
  /** Tables named by entries. */
  references: string[];
}

const customData = "minecraft:custom_data", model = "minecraft:custom_model_data", bookContent = "minecraft:written_book_content";
const modelLists = ["floats", "flags", "strings", "colors"];
const listModes: readonly unknown[] = ["append", "insert", "replace_all", "replace_section"];
const texts = new Set(["minecraft:custom_name", "minecraft:item_name"]);
const error = (e: unknown) => e instanceof Error ? e.message : String(e);

/**
 * JSON as NBT. Java reads `custom_data` through a converter that gives each number the smallest type that holds it
 * (measured on 1.21.4, 1.21.11, 26.2 and 26.3); other components have their own types, for which an int stands.
 */
function jsonNbt(value: unknown, smallest: boolean): NbtTag {
  if (typeof value === "string") return nbt.string(value);
  if (typeof value === "boolean") return nbt.byte(value ? 1 : 0);
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      if (smallest && value >= -128 && value <= 127) return nbt.byte(value);
      if (smallest && value >= -32768 && value <= 32767) return {type: "short", value};
      if (value >= -2147483648 && value <= 2147483647) return nbt.int(value);
      if (Number.isSafeInteger(value)) return {type: "long", value: BigInt(value)};
    }
    return {type: Math.fround(value) === value ? "float" : "double", value};
  }
  if (Array.isArray(value)) return nbtList(value.map(item => jsonNbt(item, smallest)));
  return {type: "compound", value: new Map(Object.entries(object(value)).map(([key, item]) => [key, jsonNbt(item, smallest)]))};
}

/** The blocks of `can_break` or `can_place_on` under their current IDs. */
function currentBlocks(tag: NbtTag, version: string): NbtTag {
  if (tag.type === "string") {
    const name = /[:#]/.test(tag.value) ? tag.value : "minecraft:" + tag.value, id = currentId(name, version);
    return id === name ? tag : nbt.string(id);
  }
  if (tag.type === "list") return {...tag, value: tag.value.map(item => currentBlocks(item, version))};
  if (tag.type !== "compound") return tag;
  return {type: "compound", value: new Map([...tag.value].map(([key, value]) => [key, key === "blocks" || key === "predicates" ? currentBlocks(value, version) : value]))};
}

/** A book that Java would accept, to check the parts of one. */
const bookWith = (part: NbtCompound): NbtCompound => ({type: "compound", value: new Map([["title", nbt.string("")], ["author", nbt.string("")], ...part.value])});

class Reader {
  readonly problems = new Set<string>();
  readonly warnings = new Set<string>();
  readonly references = new Set<string>();
  private readonly version: string;
  private readonly mappings: MappingLookup | undefined;
  /** 26.3 renamed the fields and ignores the old names. */
  private readonly modern: boolean;
  /** Java 1.20.5 to 1.21.4 hold the text of components as JSON strings. */
  private readonly jsonText: boolean;

  constructor(version: string, mappings: MappingLookup | undefined) {
    this.version = version;
    this.mappings = mappings;
    this.modern = !isEarlierJavaRelease(version, "26.3");
    this.jsonText = isEarlierJavaRelease(version, "1.21.5");
  }

  private list(value: unknown): unknown[] {
    if (value === undefined) return [];
    if (Array.isArray(value)) return value;
    if (!this.modern) throw Error("expected array");
    return [value];
  }

  private condition(raw: Record<string, unknown>): Predicate | undefined {
    const source = raw[this.modern ? "condition" : "conditions"];
    if (source === undefined || !this.modern && !this.list(source).length) return;
    const predicate = readPredicate(this.settle(source), this.mappings, this.version);
    for (const reason of predicateProblems(predicate)) this.problems.add(`条件を評価できない: ${reason}`);
    return predicate;
  }
  /** Replace the conditions whose result this loot source fixes. */
  private settle(raw: unknown): unknown {
    if (Array.isArray(raw)) return raw.map(value => this.settle(value));
    if (!raw || typeof raw !== "object") return raw;
    const o = raw as Record<string, unknown>, key = this.modern ? "type" : "condition", id = o[key];
    const name = typeof id === "string" ? id.includes(":") ? id : "minecraft:" + id : "";
    if (Object.hasOwn(fixedConditions, name)) return {[key]: fixedConditions[name] ? "minecraft:all_of" : "minecraft:any_of", terms: []};
    return {...o, ...(o.terms !== undefined && {terms: this.settle(o.terms)}), ...(o.term !== undefined && {term: this.settle(o.term)})};
  }

  /** 26.3 truncates fractions; earlier versions round them (measured on 1.20.4, 1.21.4, 1.21.11 and 26.2). */
  private integer(value: number): number { return this.modern ? Math.floor(value) : Math.round(value); }
  private constant(value: unknown): number | undefined {
    if (typeof value === "number") return value;
    const o = object(value);
    return o.type !== undefined && resourceId(o.type) === "minecraft:constant" ? number(o.value) : undefined;
  }
  private number(raw: unknown, what: string): LootNumber | undefined {
    const constant = (value: unknown) => this.constant(value);
    const value = constant(raw);
    if (value !== undefined) return this.integer(value);
    const o = object(raw), type = o.type === undefined ? "minecraft:uniform" : resourceId(o.type);
    if (type === "minecraft:uniform") {
      const min = constant(o.min), max = constant(o.max);
      if (min !== undefined && max !== undefined && Number.isInteger(min) && Number.isInteger(max)) return {min, max};
    } else if (type === "minecraft:binomial") {
      const n = constant(o.n), p = constant(o.p);
      if (n !== undefined && p !== undefined && Number.isInteger(n)) return {n, p};
    }
    this.problems.add(`${what}の数値の決め方 ${type} をこの値で再現できない`);
  }
  private fraction(raw: unknown, what: string): LootFraction | undefined {
    const value = this.constant(raw);
    if (value !== undefined) return value;
    const o = object(raw), type = o.type === undefined ? "minecraft:uniform" : resourceId(o.type);
    const from = type === "minecraft:uniform" ? this.constant(o.min) : undefined, to = type === "minecraft:uniform" ? this.constant(o.max) : undefined;
    if (from !== undefined && to !== undefined) return {from, to};
    this.problems.add(`${what}の数値の決め方 ${type} をこの値で再現できない`);
  }

  /** The JSON of a text in `set_name` or `set_lore`. */
  private rawText(raw: unknown): NbtTag {
    if (!readsLenientText(this.version)) return jsonNbt(raw, false);
    const text = lenientText(raw);
    if (!text) throw Error("invalid text component");
    return jsonNbt(text.changed ? text.value : raw, false);
  }
  /** Text of a component as NBT text, whatever the version's own form is. */
  private text(value: NbtTag): NbtTag {
    const parsed = parseText(value, this.jsonText);
    if (!parsed) throw Error("invalid text component");
    return parsed;
  }
  private component(key: string, raw: unknown): NbtTag {
    const value = jsonNbt(raw, key === customData);
    if (texts.has(key)) return this.text(value);
    if (key === "minecraft:lore" && value.type === "list") return nbtList(value.value.map(line => this.text(line)));
    if (key === customData && value.type === "string") return parseSnbt(value.value);
    if (key === bookContent && value.type === "compound" && this.jsonText) {
      const pages = value.value.get("pages");
      if (pages?.type === "list") value.value.set("pages", nbtList(pages.value.map(page => {
        const raw = page.type === "compound" ? page.value.get("raw") : undefined;
        return this.text(raw ?? page);
      })));
    }
    if (key !== model || value.type === "compound") return value;
    const upgraded = normalizeModelData<ItemComponent>({key, removed: false, value});
    if (typeof upgraded === "string") throw Error(upgraded);
    return upgraded.value!;
  }

  /** The stack that shows how Bedrock holds the components. The item is unknown for the functions of pools and tables. */
  private stack(id: string | undefined, components: ItemComponent[]) {
    const some = components.some(({key}) => key === bookContent) ? "minecraft:written_book" : "minecraft:enchanted_book";
    return stackSpec({kind: "item", id: id ?? some, tag: false, components}, 1, false);
  }
  /** Keep the components that Bedrock can hold, and note the others and what is lost of the kept ones. */
  private accept(id: string | undefined, components: [key: string, value: NbtTag][]): Extract<LootFunction, {kind: "set"}> | undefined {
    const kept: ItemComponent[] = [];
    for (const [key, source] of components) {
      const value = key === "minecraft:can_break" || key === "minecraft:can_place_on" ? currentBlocks(source, this.version) : source;
      const blocks = this.mappings && componentBlocks({key, value}, this.mappings);
      const component: ItemComponent = {key, removed: false, value, ...(blocks && {bedrockBlocks: blocks})};
      const spec = this.stack(id, [component]);
      if (typeof spec === "string") this.problems.add(spec);
      else kept.push(component);
    }
    if (!kept.length) return;
    const spec = this.stack(id, kept);
    if (typeof spec !== "string") for (const warning of spec.warnings) this.warnings.add(warning);
    const blocks = Object.fromEntries(kept.flatMap(({key, bedrockBlocks}) => bedrockBlocks ? [[key, bedrockBlocks]] : []));
    return {kind: "set", components: serializeStorage({type: "compound", value: new Map(kept.map(({key, value}) => [key, value!]))}),
      ...(Object.keys(blocks).length && {blocks})};
  }

  private data(raw: unknown): LootFunction {
    const tag = typeof raw === "string" ? parseSnbt(raw) : jsonNbt(object(raw), true);
    if (tag.type !== "compound") throw Error("expected compound SNBT");
    return {kind: "data", tag: serializeStorage(tag)};
  }

  /** `set_nbt` of Java 1.20.4 and earlier, which merges into the item's tag. */
  private legacyTag(id: string | undefined, raw: unknown): LootFunction[] {
    const tag = typeof raw === "string" ? parseSnbt(raw) : undefined;
    if (tag?.type !== "compound") throw Error("expected compound SNBT");
    const effects = isEarlierJavaRelease(this.version, "1.20.2") ? upgrade1_20_2ItemTag(tag, id) : tag;
    const {data, book, components, problems} = legacyParts(readsLenientText(this.version) ? upgrade1_20_3ItemTag(effects) : effects), functions: LootFunction[] = [];
    for (const problem of problems) this.problems.add(problem);
    if (data) functions.push({kind: "data", tag: serializeStorage(data)});
    if (book && this.accept(id, [[bookContent, bookWith(book)]])) functions.push({kind: "data", component: bookContent, tag: serializeStorage(book)});
    const set = this.accept(id, components);
    return set ? [...functions, set] : functions;
  }

  /** The mode of a list edit, with its places. */
  private listEdit(o: Record<string, unknown>, mode = o.mode): {mode: ListMode; offset?: number; size?: number} {
    if (!listModes.includes(mode)) throw Error("invalid list mode");
    const offset = o.offset === undefined ? 0 : number(o.offset);
    return {mode: mode as ListMode, ...(offset && {offset}), ...(o.size !== undefined && {size: number(o.size)})};
  }
  private lore(id: string | undefined, o: Record<string, unknown>): LootFunction | undefined {
    const edit = this.listEdit(o, isEarlierJavaRelease(this.version, "1.20.5") ? o.replace === true ? "replace_all" : "append" : o.mode);
    if (!Array.isArray(o.lore)) throw Error("invalid set_lore");
    const lines = nbtList(o.lore.map(line => this.rawText(line)));
    if (o.lore.length && !this.accept(id, [["minecraft:lore", lines]])) return;
    return {kind: "list", component: "minecraft:lore", lines: serializeStorage(nbt.compound({lines})), ...edit};
  }
  private pages(id: string | undefined, o: Record<string, unknown>): LootFunction | undefined {
    const edit = this.listEdit(o), content = this.component(bookContent, {pages: o.pages}) as NbtCompound, pages = content.value.get("pages");
    if (pages?.type !== "list") throw Error("invalid set_written_book_pages");
    if (!this.accept(id, [[bookContent, bookWith(content)]])) return;
    return {kind: "list", component: bookContent, field: "pages", lines: serializeStorage(nbt.compound({lines: pages})), ...edit};
  }
  /** Java 1.20.5 to 1.21.3 set one number. Later versions edit four lists. */
  private modelData(id: string | undefined, o: Record<string, unknown>): LootFunction[] {
    if (isEarlierJavaRelease(this.version, "1.21.4")) {
      const value = this.number(o.value, "set_custom_model_data ");
      if (value === undefined) return [];
      if (typeof value !== "number") throw Error("乱数の値は未対応");
      const set = this.accept(id, [[model, this.component(model, value)]]);
      return set ? [set] : [];
    }
    return modelLists.flatMap((field): LootFunction[] => {
      if (o[field] === undefined) return [];
      const list = object(o[field]), lines = jsonNbt(list.values, false);
      if (!this.accept(id, [[model, nbt.compound({[field]: lines})]])) return [];
      return [{kind: "list", component: model, field, lines: serializeStorage(nbt.compound({lines})), ...this.listEdit(list)}];
    });
  }
  private enchantments(id: string | undefined, o: Record<string, unknown>): LootFunction[] {
    const levels: Record<string, LootNumber> = {}, highest = nbt.compound({});
    for (const [name, raw] of Object.entries(object(o.enchantments))) {
      const level = this.number(raw, "エンチャントのレベル");
      if (level === undefined) continue;
      levels[resourceId(name)] = level;
      const top = typeof level === "number" ? level : "max" in level ? level.max : level.n;
      highest.value.set(resourceId(name), nbt.int(Math.max(0, Math.min(255, top))));
    }
    // Only for the warnings.
    const item = id === "minecraft:book" ? "minecraft:enchanted_book" : id;
    if (!highest.value.size || !this.accept(item, [["minecraft:enchantments", highest]])) return [];
    return [{kind: "enchant", levels, ...(o.add === true && {add: true})}];
  }

  private function(raw: unknown, id: string | undefined): LootFunction[] {
    if (typeof raw === "string") { this.problems.add(`アイテム修飾子の参照 ${raw} は未対応で、適用しない`); return []; }
    const o = object(raw), type = resourceId(o[this.modern ? "type" : "function"]);
    const read = (): LootFunction[] => {
      const one = (fn: LootFunction | undefined) => fn ? [fn] : [];
      switch (type) {
        case "minecraft:set_count": {
          const count = this.number(o.count, "個数");
          return count === undefined ? [] : [{kind: "count", count, ...(o.add === true && {add: true})}];
        }
        case "minecraft:set_components": {
          const components: [string, NbtTag][] = [], remove: string[] = [];
          for (const [name, value] of Object.entries(object(o.components))) {
            const key = resourceId(name.replace(/^!/, ""));
            if (name.startsWith("!")) { remove.push(key); this.problems.add(`アイテムが元から持つコンポーネント ${key} の除去は再現しない`); }
            else try { components.push([key, this.component(key, value)]); }
            catch (e) { this.problems.add(`アイテムのコンポーネント ${key} を読めない: ${error(e)}`); }
          }
          const fn = this.accept(id, components);
          if (!remove.length) return one(fn);
          return [{...(fn ?? {kind: "set", components: serializeStorage(nbt.compound({}))}), remove}];
        }
        case "minecraft:set_custom_data": return [this.data(o.tag)];
        case "minecraft:set_name": return o.name === undefined ? []
          : one(this.accept(id, [[o.target === "item_name" ? "minecraft:item_name" : "minecraft:custom_name", this.rawText(o.name)]]));
        case "minecraft:set_lore": return one(this.lore(id, o));
        case "minecraft:set_written_book_pages": return one(this.pages(id, o));
        case "minecraft:set_enchantments": return this.enchantments(id, o);
        case "minecraft:set_damage": {
          const left = this.fraction(o.damage, "耐久値");
          return left === undefined ? [] : [{kind: "durability", left, ...(o.add === true && {add: true})}];
        }
        case "minecraft:set_custom_model_data": return this.modelData(id, o);
        // Reports the loss. Bedrock stacks cannot hold modifiers.
        case "minecraft:set_attributes": return one(this.accept(id, [["minecraft:attribute_modifiers", nbtList([])]]));
        case "minecraft:set_nbt": if (isEarlierJavaRelease(this.version, "1.20.5")) return this.legacyTag(id, o.tag);
      }
      if (inertFunctions.has(type)) return [];
      this.problems.add(`アイテム修飾子 ${type} は未対応で、適用しない`);
      return [];
    };
    const functions = read();
    if (!functions.length) return [];
    const when = this.condition(o);
    if (!when) return functions;
    // An item without this change is more use than a command that fails.
    return predicateProblems(when).length ? [] : functions.map(fn => ({...fn, when}));
  }
  private functions(raw: Record<string, unknown>, id?: string): {functions?: LootFunction[]} {
    const functions = this.list(raw[this.modern ? "modifier" : "functions"]).flatMap(fn => this.function(fn, id));
    return functions.length ? {functions} : {};
  }
  private when(raw: Record<string, unknown>): {when?: Predicate} {
    const when = this.condition(raw);
    return when ? {when} : {};
  }

  private unsupported(reason: string): Extract<LootEntry, {kind: "unsupported"}> {
    this.problems.add(reason);
    return {kind: "unsupported", reason};
  }
  private entry(raw: unknown): LootEntry {
    const o = object(raw), type = resourceId(o.type), common = this.when(o);
    if (type === "minecraft:alternatives" || type === "minecraft:group" || type === "minecraft:sequence") {
      const children = this.list(o.children).map(child => this.entry(child));
      return {...common, kind: type === "minecraft:alternatives" ? "alternatives" : type === "minecraft:group" ? "group" : "sequence", children};
    }
    const weight = o.weight === undefined ? 1 : number(o.weight), weighted = {...common, ...(weight !== 1 && {weight})};
    switch (type) {
      case "minecraft:item": {
        const id = currentId(resourceId(o.name), this.version);
        // A signed book is made from the writable one.
        const made = id === "minecraft:written_book" ? "minecraft:writable_book" : id;
        if (id !== "minecraft:air" && this.mappings && !this.mappings.scriptItem(made)) {
          return {...weighted, ...this.unsupported(`Script API で一意に扱える BE のアイテム ID がない: ${id}`)};
        }
        return {...weighted, kind: "item", id, ...this.functions(o, id)};
      }
      case "minecraft:empty": return {...weighted, kind: "empty"};
      case "minecraft:loot_table": {
        const value = o[isEarlierJavaRelease(this.version, "1.20.5") ? "name" : "value"];
        const table = typeof value === "string" ? resourceId(value) : this.table(value);
        if (typeof table === "string") this.references.add(table);
        return {...weighted, kind: "table", table, ...this.functions(o)};
      }
    }
    return {...weighted, ...this.unsupported(`ルートテーブルの項目 ${type} は未対応で、選ばれるとコマンドが失敗する`)};
  }
  private pool(raw: unknown): LootPool {
    const o = object(raw), rolls = this.number(o.rolls, "抽選回数");
    const rest = {...this.functions(o), ...this.when(o)};
    if (rolls === undefined) return {rolls: 1, entries: [this.unsupported("抽選回数を決められないプールがあり、コマンドが失敗する")], ...rest};
    return {rolls, entries: this.list(o.entries).map(entry => this.entry(entry)), ...rest};
  }
  table(raw: unknown): LootTable {
    const o = object(raw);
    return {pools: this.list(o.pools).map(pool => this.pool(pool)), ...this.functions(o)};
  }
}

/** Conversion only: compile a loot table file of the given Java version. */
export function readLootTable(raw: unknown, mappings?: MappingLookup, version = "26.3"): LootTableReading {
  const reader = new Reader(version, mappings);
  let table: LootTable | undefined;
  try { table = reader.table(raw); } catch (e) { reader.problems.clear(); reader.warnings.clear(); reader.problems.add(`定義を読めない: ${error(e)}`); }
  return {...(table && {table}), problems: [...reader.problems], warnings: [...reader.warnings], references: [...reader.references]};
}
