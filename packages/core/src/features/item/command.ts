import type { MappingLookup } from "../../mappings/mappings.ts";
import { readJsonText, type ArgumentValue, type ItemPredicateTest } from "../../command/arguments.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { StringReader } from "../../command/reader.ts";
import type { NbtCompound, NbtTag } from "../../nbt/nbt.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext, type Position } from "../../runtime/context.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { blockPosition } from "../../runtime/world.ts";
import { toRawText } from "../text/rawtext.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";

export type ItemPredicate = Extract<ArgumentValue, {kind: "itemPredicate"}>;
export type ItemTarget = {entities: string[]; slots: string[]} | {dimension: string; position: Position; slots: string[]};
export interface StackSpec {
  id: string;
  amount: number;
  name?: string;
  lore?: string[];
  enchantments?: [string, number][];
  customData?: NbtTag;
  /** Set by block NBT only (#889). `give` and `item` reject them until #895. */
  damage?: number;
  customModelData?: NbtTag;
  book?: {title: string; author: string; pages: string[]};
}
export type ItemOperation =
  | {kind: "give"; players: string[]; stack: StackSpec}
  | {kind: "clear"; players: string[]; predicate: ItemPredicate; max: number}
  | {kind: "replace"; to: ItemTarget; source: StackSpec | ItemTarget}
  | {kind: "count"; from: ItemTarget; predicate: ItemPredicate};

type Item = Extract<ArgumentValue, {kind: "item"}>;
type Target = {block: boolean; argument: ParsedNode; slots: string[]};
type Plan =
  | {kind: "give"; player: ParsedNode; stack: StackSpec}
  | {kind: "clear"; player: ParsedNode; predicate: ItemPredicate; max: number}
  | {kind: "replace"; to: Target; source: StackSpec | Target};

const customData = "minecraft:custom_data";
const countKey = "minecraft:count";
const air = "minecraft:air";
const fail = (error: string): Extract<ExecutionResult, {success: false}> => ({success: false, error});
const range = (prefix: string, size: number) => Array.from({length: size}, (_, i) => prefix + i);
const slotGroups = new Map([
  ["container", range("container.", 54)], ["hotbar", range("hotbar.", 9)], ["inventory", range("inventory.", 27)],
  ["weapon", ["weapon.mainhand", "weapon.offhand"]], ["armor", ["armor.head", "armor.chest", "armor.legs", "armor.feet"]],
]);

function target(kind: ParsedNode | undefined, node: ParsedNode | undefined, slot: ParsedNode | undefined): Target | undefined {
  if (!node || slot?.value?.kind !== "word") return;
  const block = kind?.name === "block";
  if (block ? node.value?.kind !== "coordinates" : kind?.name !== "entity" || !entityTarget(node.value)) return;
  const name = slot.value.value;
  const [group, index] = name.split(".");
  const groupSlots = slotGroups.get(group!);
  if (!groupSlots || block && group !== "container") return;
  const slots = index === "*" ? groupSlots : groupSlots.includes(name) ? [name] : [];
  if (slots.length) return {block, argument: node, slots};
}

function text(value: NbtTag, json: boolean): string | undefined {
  if (json && value.type === "string") {
    const reader = new StringReader(value.value);
    try {
      value = readJsonText(reader);
      reader.skipWhitespace();
      if (reader.canRead()) return;
    } catch { return; }
  }
  const rendered = toRawText(value, {selector: () => ({ok: false, message: "動的なセレクタ"})});
  // BE treats these two Java format codes as colors.
  if (rendered.issues.length || !rendered.rawtext.rawtext.every(part => part.text !== undefined && Object.keys(part).length === 1)) return;
  const plain = rendered.rawtext.rawtext.map(part => part.text).join("");
  if (!/§[mn]/.test(plain)) return plain;
}

function bookSpec(value: NbtTag, json: boolean): StackSpec["book"] {
  if (value.type !== "compound" || [...value.value.keys()].some(k => !["title", "author", "pages", "generation", "resolved"].includes(k))) return;
  const raw = (tag: NbtTag | undefined) => tag?.type === "compound" && tag.value.size === 1 && tag.value.has("raw") ? tag.value.get("raw") : tag;
  const title = raw(value.value.get("title")), author = value.value.get("author"), pages = value.value.get("pages");
  const generation = value.value.get("generation");
  if (title?.type !== "string" || title.value.length < 1 || title.value.length > 16 || author?.type !== "string"
      || generation && (generation.type !== "int" || generation.value !== 0)
      || pages && (pages.type !== "list" || pages.value.length > 50)) return;
  const strings = pages?.value.map(page => text(raw(page)!, json)) ?? [];
  if (strings.every((page): page is string => page !== undefined && page.length <= 256)) {
    return {title: title.value, author: author.value, pages: strings};
  }
}

function enchantments(value: NbtTag): StackSpec["enchantments"] {
  if (value.type !== "compound") return;
  if (value.value.has("levels")) {
    if ([...value.value.keys()].some(k => k !== "levels" && k !== "show_in_tooltip")) return;
    const tooltip = value.value.get("show_in_tooltip");
    if (tooltip && (tooltip.type !== "byte" || !tooltip.value)) return;
    value = value.value.get("levels")!;
    if (value.type !== "compound") return;
  }
  const result: [string, number][] = [];
  for (const [id, level] of value.value) {
    if (level.type !== "int" || level.value < 1) return;
    result.push([id.includes(":") ? id : "minecraft:" + id, level.value]);
  }
  return result;
}

function stackSpec(item: Item, amount: number, json: boolean): StackSpec | string {
  if (item.legacyTag || item.id === air && item.components.length) return "未対応のアイテム NBT";
  const spec: StackSpec = {id: item.id, amount};
  const seen = new Set<string>();
  for (const {key, value, removed} of item.components) {
    if (removed || !value || seen.has(key)) return `アイテムのコンポーネント ${key} の除去・重複は未対応`;
    seen.add(key);
    switch (key) {
      case "minecraft:custom_name": {
        const name = text(value, json);
        if (name && name.length <= 255) {
          spec.name = name;
          continue;
        }
        break;
      }
      case "minecraft:lore": {
        const lines = value.type === "list" && value.value.map(line => text(line, json));
        if (lines && lines.length <= 20 && lines.every((line): line is string => line !== undefined && line.length <= 50)) {
          spec.lore = lines;
          continue;
        }
        break;
      }
      case "minecraft:enchantments": {
        const levels = enchantments(value);
        if (levels) {
          spec.enchantments = levels;
          continue;
        }
        break;
      }
      case customData:
        if (value.type === "compound") {
          spec.customData = value;
          continue;
        }
        break;
      case "minecraft:written_book_content": {
        const book = item.id === "minecraft:written_book" ? bookSpec(value, json) : undefined;
        if (book) {
          spec.book = book;
          continue;
        }
        break;
      }
    }
    return `アイテムのコンポーネント ${key} をこの値で再現できない`;
  }
  return spec;
}

/** The stack that an NBT `components` compound describes, or the component that cannot be represented. */
export function componentStackSpec(id: string, amount: number, components: NbtCompound, json: boolean): StackSpec | string {
  const own: Pick<StackSpec, "damage" | "customModelData"> = {};
  const shared: Item["components"] = [];
  for (const [name, value] of components.value) {
    const key = name.includes(":") ? name : "minecraft:" + name;
    if (key === "minecraft:damage") {
      if (value.type !== "int" || value.value < 0) return `アイテムのコンポーネント ${key} をこの値で再現できない`;
      own.damage = value.value;
    } else if (key === "minecraft:custom_model_data") own.customModelData = value;
    else shared.push({key, value, removed: false});
  }
  const spec = stackSpec({kind: "item", id, tag: false, components: shared}, amount, json);
  return typeof spec === "string" ? spec : {...spec, ...own};
}

function countTest(test: ItemPredicateTest): boolean {
  const value = test.value;
  if (!value) return false;
  if (value.type === "int") return true;
  return test.op === "~" && value.type === "compound" && [...value.value].every(
    ([key, bound]) => (key === "min" || key === "max") && bound.type === "int",
  );
}

export function itemPredicateRejection(predicate: ItemPredicate): string | undefined {
  if (predicate.alternatives.length > 1 && predicate.alternatives.some(group => group.length > 1)) return "アイテム条件の OR と AND の混在は未対応";
  if (predicate.tag || predicate.legacyTag) return "アイテムタグ・旧形式の述語は未対応";
  for (const test of predicate.alternatives.flat()) {
    if (test.key === customData && (!test.op || test.value?.type === "compound")) continue;
    if (test.key === countKey && countTest(test)) continue;
    return `アイテムの条件 ${test.key} を再現できない`;
  }
}

function plan(ir: CommandIR): Plan | string | undefined {
  const command = ir.command;
  if (!command) return;
  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = command.nodes;
  if (command.name === "give" && second?.value?.kind === "item" && second.value.components.length) {
    if (!first || !entityTarget(first.value) || second.value.id === air) return "give の対象またはアイテムが未対応";
    const stack = stackSpec(second.value, third?.value?.kind === "number" ? third.value.value : 1, irTextFormat(ir) === "json");
    return typeof stack === "string" ? stack : {kind: "give", player: first, stack};
  }
  if (command.name === "clear" && second?.value?.kind === "itemPredicate"
      && (second.value.alternatives.length || second.value.id === "*" || second.value.tag)) {
    const reason = itemPredicateRejection(second.value);
    if (reason) return reason;
    if (!first || !entityTarget(first.value)) return "clear の対象が未対応";
    return {kind: "clear", player: first, predicate: second.value, max: third?.value?.kind === "number" ? third.value.value : -1};
  }
  if (command.name !== "item") return;
  if (first?.name !== "replace") return "item modify のアイテム修飾子は未対応";
  const to = target(second, third, fourth);
  if (!to) return "item replace の配置先スロットまたは対象が未対応";
  if (fifth?.name === "with" && sixth?.value?.kind === "item") {
    const source = stackSpec(sixth.value, seventh?.value?.kind === "number" ? seventh.value.value : 1, irTextFormat(ir) === "json");
    return typeof source === "string" ? source : {kind: "replace", to, source};
  }
  if (fifth?.name === "from" && command.nodes.length === 8) {
    const source = target(sixth, seventh, eighth);
    if (source?.slots.length === 1) return {kind: "replace", to, source};
  }
  return "item replace from は修飾子のない単一の取得元スロットに対応";
}

function mappingRejection(id: string, mappings: MappingLookup | undefined): string | undefined {
  if (id !== "*" && id !== air && mappings && !mappings.scriptItem(id)) {
    return `Script API で一意に扱える BE のアイテム ID がない: ${id}`;
  }
}

export function itemCommandRejection(ir: CommandIR, mappings?: MappingLookup): string | undefined {
  const result = plan(ir);
  if (typeof result === "string" || !result) return result;
  if (result.kind === "clear") return mappingRejection(result.predicate.id, mappings);
  const stack = result.kind === "give" ? result.stack : result.source;
  if ("id" in stack) return mappingRejection(stack.book ? "minecraft:writable_book" : stack.id, mappings);
}

function select(state: RuntimeState, context: ExecutionContext, node: ParsedNode, players: boolean) {
  return selectRuntimeEntities(state, context, entityTarget(node.value)!, players);
}

function resolve(state: RuntimeState, context: ExecutionContext, source: string, target: Target): ItemTarget | Extract<ExecutionResult, {success: false}> {
  const {argument, slots} = target;
  if (target.block) return {dimension: context.dimension, position: blockPosition(argument, source, context, state.host), slots};
  const entities = select(state, context, argument, false);
  return Array.isArray(entities) ? {entities: entities.map(e => e.id), slots} : entities;
}

export function countItems(state: RuntimeState, context: ExecutionContext, source: string, nodes: ParsedNode[]): ExecutionResult {
  const [ , kind, input, slots, argument] = nodes;
  const from = target(kind, input, slots);
  const predicate = argument?.value;
  if (!from || predicate?.kind !== "itemPredicate") return fail("unsupported items target or slots");
  const rejection = itemPredicateRejection(predicate);
  if (rejection) return fail("unsupported: " + rejection);
  const resolved = resolve(state, context, source, from);
  if ("success" in resolved) return resolved;
  return state.host?.itemCommand?.({kind: "count", from: resolved, predicate}) ?? fail("unsupported items host");
}

export function itemConditionRejection(nodes: ParsedNode[], mappings?: MappingLookup): string | undefined {
  const [, kind, input, slots, argument] = nodes;
  if (!target(kind, input, slots) || argument?.value?.kind !== "itemPredicate") return "items の対象・スロットが未対応";
  return itemPredicateRejection(argument.value) ?? mappingRejection(argument.value.id, mappings);
}

export const itemRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const result = plan(input.ir);
    const extras = {warnings: [], requiredContext: []};
    return result && typeof result !== "string" ? {status: "runtime", reason: "Script API のアイテム操作", ...extras}
      : {status: "unsupported", reason: result ?? "アイテム操作の対象外", ...extras};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const operation = plan(ir);
    const host = state.host?.itemCommand;
    if (!operation || typeof operation === "string" || !host) return fail("unsupported item command or host");
    if (operation.kind === "replace") {
      const to = resolve(state, context, ir.source, operation.to);
      if ("success" in to) return to;
      const source = "argument" in operation.source ? resolve(state, context, ir.source, operation.source) : operation.source;
      if ("success" in source) return source;
      return host({kind: "replace", to, source});
    }
    const entities = select(state, context, operation.player, true);
    if (!Array.isArray(entities)) return entities;
    if (!entities.length) return fail("no player was found");
    return host({...operation, players: entities.map(e => e.id)});
  },
};
