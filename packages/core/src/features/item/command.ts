import { summonItemRejection } from "../entity/special-summon.ts";
import { isFrameType } from "../entity/frame.ts";
import { targetEntityType } from "../entity_nbt/virtual.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";
import type { ArgumentValue, ItemPredicateTest } from "../../command/arguments.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext, type Position } from "../../runtime/context.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { blockPosition } from "../../runtime/world.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";
import { comparesStoredComponent, stackSpec, type StackSpec } from "./components.ts";

export type ItemPredicate = Extract<ArgumentValue, {kind: "itemPredicate"}>;
export type ItemTarget = {entities: string[]; slots: string[]} | {dimension: string; position: Position; slots: string[]};
export type ItemOperation =
  | {kind: "give"; players: string[]; stack: StackSpec}
  | {kind: "clear"; players: string[]; predicate: ItemPredicate; max: number}
  | {kind: "replace"; to: ItemTarget; source: StackSpec | ItemTarget}
  | {kind: "count"; from: ItemTarget; predicate: ItemPredicate}
  /** `loot` outputs (#894). An undefined stack is Java's empty stack; the host splits stacks above the maximum size. */
  | {kind: "lootGive"; players: string[]; stacks: LootStacks}
  | {kind: "lootInsert"; dimension: string; position: Position; stacks: LootStacks}
  | {kind: "lootSpawn"; dimension: string; position: Position; stacks: LootStacks}
  /** Replaces the whole content, scattered over the slots as Java unpacks a `LootTable` (#1032). */
  | {kind: "lootFill"; dimension: string; position: Position; stacks: LootStacks}
  /** Fills `count` (by default, one per stack) consecutive Java slot numbers from `slot`. */
  | {kind: "lootReplace"; to: {entities: string[]} | {dimension: string; position: Position}; slot: number; count?: number; stacks: LootStacks};
export type LootStacks = readonly (StackSpec | undefined)[];

type Target = {block: boolean; argument: ParsedNode; slots: string[]};
type Plan =
  | {kind: "give"; player: ParsedNode; stack: StackSpec; warnings: string[]}
  | {kind: "clear"; player: ParsedNode; predicate: ItemPredicate; max: number}
  | {kind: "replace"; to: Target; source: StackSpec | Target; warnings?: string[]};

const customData = "minecraft:custom_data";
const countKey = "minecraft:count";
const air = "minecraft:air";
/** Java IDs whose Bedrock item the native `clear` and `give` cannot name: a syntax error (#974, #1231, measured by poc/clear-items and poc/give-items). */
const unnamedInCommands: ReadonlySet<string> = new Set(["minecraft:written_book"]);
const fail = (error: string): Extract<ExecutionResult, {success: false}> => ({success: false, error});
const range = (prefix: string, size: number) => Array.from({length: size}, (_, i) => prefix + i);
const slotGroups = new Map([
  ["container", range("container.", 54)], ["hotbar", range("hotbar.", 9)], ["inventory", range("inventory.", 27)],
  ["weapon", ["weapon.mainhand", "weapon.offhand"]], ["armor", ["armor.head", "armor.chest", "armor.legs", "armor.feet"]],
]);

/** `contents` is the only slot of a dropped item (#1353) and of a frame, where it can only be read (#1222). */
function target(kind: ParsedNode | undefined, node: ParsedNode | undefined, slot: ParsedNode | undefined): Target | undefined {
  if (!node || slot?.value?.kind !== "word") return;
  const block = kind?.name === "block";
  if (block ? node.value?.kind !== "coordinates" : kind?.name !== "entity" || !entityTarget(node.value)) return;
  if (!block && slot.value.value === "contents") return {block, argument: node, slots: ["contents"]};
  const name = slot.value.value === "weapon" ? "weapon.mainhand" : slot.value.value;
  const [group, index] = name.split(".");
  const groupSlots = slotGroups.get(group!);
  if (!groupSlots || block && group !== "container") return;
  const slots = index === "*" ? groupSlots : groupSlots.includes(name) ? [name] : [];
  if (slots.length) return {block, argument: node, slots};
}

function countTest(test: ItemPredicateTest): boolean {
  const value = test.value;
  if (!value) return false;
  if (value.type === "int") return true;
  return test.op === "~" && value.type === "compound" && [...value.value].every(
    ([key, bound]) => (key === "min" || key === "max") && bound.type === "int",
  );
}

/** Whether `clear` needs the runtime to match the items. Bedrock's `clear` only takes an ID that it can name. */
export const clearNeedsRuntime = ({id, tag, legacyTag, alternatives}: ItemPredicate): boolean =>
  id === "*" || !!tag || !!legacyTag || alternatives.length > 0 || unnamedInCommands.has(id);

/** Whether `give` needs the runtime to make the stack. */
export const giveNeedsRuntime = ({id, components}: Extract<ArgumentValue, {kind: "item"}>): boolean =>
  components.length > 0 || unnamedInCommands.has(id);

export function itemPredicateRejection(predicate: ItemPredicate): string | undefined {
  if (predicate.alternatives.length > 1 && predicate.alternatives.some(group => group.length > 1)) return "アイテム条件の OR と AND の混在は未対応";
  if (predicate.tag || predicate.legacyTag) return "アイテムタグ・旧形式の述語は未対応";
  for (const test of predicate.alternatives.flat()) {
    if (test.key === customData && (!test.op || test.value?.type === "compound")) continue;
    if (test.key === countKey && countTest(test)) continue;
    if (comparesStoredComponent(test)) continue;
    return `アイテムの条件 ${test.key} を再現できない`;
  }
}

function plan(ir: CommandIR): Plan | string | undefined {
  const command = ir.command;
  if (!command) return;
  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = command.nodes;
  if (command.name === "give" && second?.value?.kind === "item" && giveNeedsRuntime(second.value)) {
    if (!first || !entityTarget(first.value) || second.value.id === air) return "give の対象またはアイテムが未対応";
    const spec = stackSpec(second.value, third?.value?.kind === "number" ? third.value.value : 1, irTextFormat(ir) === "json");
    return typeof spec === "string" ? spec : {kind: "give", player: first, ...spec};
  }
  if (command.name === "clear" && second?.value?.kind === "itemPredicate" && clearNeedsRuntime(second.value)) {
    const reason = itemPredicateRejection(second.value);
    if (reason) return reason;
    if (!first || !entityTarget(first.value)) return "clear の対象が未対応";
    return {kind: "clear", player: first, predicate: second.value, max: third?.value?.kind === "number" ? third.value.value : -1};
  }
  if (command.name !== "item") return;
  if (first?.name !== "replace") return "item modify のアイテム修飾子は未対応";
  const to = target(second, third, fourth);
  if (!to) return "item replace の配置先スロットまたは対象が未対応";
  if (to.slots[0] === "contents" && isFrameType(targetEntityType(third!.value) ?? "")) return "item replace で額縁に中身を入れることはできない";
  if (fifth?.name === "with" && sixth?.value?.kind === "item") {
    const spec = stackSpec(sixth.value, seventh?.value?.kind === "number" ? seventh.value.value : 1, irTextFormat(ir) === "json");
    return typeof spec === "string" ? spec : {kind: "replace", to, source: spec.stack, warnings: spec.warnings};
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
  if (ir.command?.name === "summon") return summonItemRejection(ir, mappings);
  const result = plan(ir);
  if (typeof result === "string" || !result) return result;
  if (result.kind === "clear") return mappingRejection(result.predicate.id, mappings);
  const stack = result.kind === "give" ? result.stack : result.source;
  if ("id" in stack) return mappingRejection(stack.book ? "minecraft:writable_book" : stack.id, mappings);
}

/** What a supported `give` or `item replace` loses in Bedrock. */
export function itemCommandWarnings(ir: CommandIR): string[] {
  const result = plan(ir);
  return result && typeof result !== "string" && "warnings" in result ? result.warnings ?? [] : [];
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
    const extras = {warnings: itemCommandWarnings(input.ir), requiredContext: []};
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
