import type { MappingLookup } from "../../mappings/mappings.ts";
import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { defaultExecutionContext, scoreHolder, type Position, type RuntimeEntity } from "../../runtime/context.ts";
import { predicateProblems, readPredicate, type Predicate } from "../../runtime/predicates.ts";
import { matchesItem, readItemTest, type EquippedItem, type ItemTest } from "../../runtime/item-predicate.ts";
import { bounds, inBounds, keys, object, resourceIds, type Bounds } from "../../runtime/predicate-json.ts";
import type { Craft, CraftingRecipe } from "./crafting.ts";
import type { AdvancementDefinition } from "./state.ts";
import { bedrockEntityType } from "../../command/bedrock-command-ids.ts";

/** Triggers the runtime grants naturally. The compatibility ledger reads this list. */
export const runtimeTriggers = ["tick", "using_item", "inventory_changed", "location", "consume_item", "player_interacted_with_entity", "player_hurt_entity", "player_killed_entity", "entity_hurt_player",
  "used_totem", "item_durability_changed", "item_used_on_block", "default_block_use", "any_block_use", "recipe_crafted"] as const;
export type Trigger = typeof runtimeTriggers[number];
export type AdvancementTrigger = {trigger: Trigger; player?: Predicate; entity?: Predicate;
  /** The entity that caused the damage, and the one that dealt it (a projectile). */
  source?: Predicate; direct?: Predicate; item?: ItemTest;
  /** Conditions at the center of the used block. */
  block?: Predicate;
  /** Recipes of recipe_crafted, and the items that the ingredients must hold, each a different one. */
  recipes?: string[]; ingredients?: ItemTest[];
  /** What the listed crafting recipes take and make. The converter adds it, since Bedrock names no recipe (#1633). */
  crafts?: Record<string, CraftingRecipe>;
  /** Uses left after the change, and the (negative) change. */
  durability?: Bounds; delta?: Bounds;
  items?: ItemTest[]; slots?: Partial<Record<"occupied" | "empty" | "full", Bounds>>} | {reason: string};
export type TriggerItem = {id: string; count: number; max: number; components?: NonNullable<EquippedItem["components"]>};
export interface AdvancementEvent {
  trigger: Trigger;
  player: RuntimeEntity;
  item?: TriggerItem;
  inventory?: readonly (TriggerItem | undefined)[];
  entity?: RuntimeEntity;
  source?: RuntimeEntity;
  direct?: RuntimeEntity;
  /** Center of the used block. */
  block?: Position;
  craft?: Craft;
  wear?: {durability: number; delta: number};
}
// Native consumables with a matching Bedrock completion event. Shared by conversion and the host.
const consumableItems = new Set([
  "apple", "baked_potato", "beef", "beetroot", "beetroot_soup", "bread", "carrot", "chicken",
  "chorus_fruit", "cod", "cooked_beef", "cooked_chicken", "cooked_cod", "cooked_mutton",
  "cooked_porkchop", "cooked_rabbit", "cooked_salmon", "cookie", "dried_kelp",
  "enchanted_golden_apple", "glow_berries", "golden_apple", "golden_carrot", "honey_bottle",
  "melon_slice", "milk_bucket", "mushroom_stew", "mutton", "ominous_bottle", "poisonous_potato",
  "porkchop", "potato", "potion", "pufferfish", "pumpkin_pie", "rabbit", "rabbit_stew",
  "rotten_flesh", "salmon", "spider_eye", "suspicious_stew", "sweet_berries", "tropical_fish",
].map(id => "minecraft:" + id));

export function isConsumableItem(id: string): boolean {
  return consumableItems.has(id);
}

/**
 * Blocks Java uses themselves instead of the held item, by Bedrock ID. block-use.java.json has the result of a stick on every block of Java 26.3 (#897).
 * Bedrock reports only successful interactions, so a block that ignores the hand (an iron door) needs no exception.
 */
const usableBlock = /(?:door|fence_gate|button|lever|sign|bed|chest|shulker_box|barrel|furnace|smoker|(?<!fletching)_table|anvil|grindstone|stonecutter(?:_block)?|loom|lectern|chiseled_bookshelf|brewing_stand|beacon|bell|hopper|dispenser|dropper|crafter|noteblock|jukebox|repeater|comparator|daylight_detector(?:_inverted)?|flower_pot|cake|dragon_egg|respawn_anchor)$/;
export function isUsableBlock(id: string): boolean {
  return usableBlock.test(id);
}

/** Event stacks carry Bedrock item IDs. */
function item(raw: unknown, mappings: MappingLookup | undefined, sourceVersion: string): ItemTest {
  const test = readItemTest(raw, mappings, sourceVersion);
  return test.items && mappings ? {...test, items: test.items.map(id => mappings.scriptItem(id)!)} : test;
}
/** Unsupported criteria stay available to manual grant, but never grant naturally. */
export function readAdvancementTrigger(raw: unknown, mappings?: MappingLookup, sourceVersion = "26.3"): AdvancementTrigger | undefined {
  try {
    const o = object(raw);
    const name = typeof o.trigger === "string" ? o.trigger.replace(/^minecraft:/, "") : "";
    if (name === "impossible") return;
    if (!(runtimeTriggers as readonly string[]).includes(name)) throw Error(`unsupported trigger ${String(o.trigger)}`);
    const trigger = name as Trigger;
    const c = o.conditions === undefined ? {} : object(o.conditions);
    const fields: Record<Trigger, string[]> = {
      tick: [], location: ["location"], using_item: ["item"], consume_item: ["item"],
      inventory_changed: ["items", "slots"], player_interacted_with_entity: ["item", "entity"], player_hurt_entity: ["entity"],
      player_killed_entity: ["entity", "killing_blow"], entity_hurt_player: ["damage"],
      used_totem: ["item"], item_durability_changed: ["item", "durability", "delta"], item_used_on_block: ["location"], default_block_use: ["location"], any_block_use: ["location"],
      recipe_crafted: ["recipes", "recipe_id", "ingredients"],
    };
    keys(c, ["player", ...fields[trigger]]);
    const result: Exclude<AdvancementTrigger, {reason: string}> = {trigger};
    const entity = (raw: unknown): Predicate => {
      const loot = Array.isArray(raw) || !!raw && typeof raw === "object" && ("condition" in raw || "entity" in raw);
      const p = loot ? readPredicate(raw, mappings, sourceVersion) : readPredicate({condition: "minecraft:entity_properties", entity: "this", predicate: raw}, mappings, sourceVersion);
      const problems = predicateProblems(p);
      if (problems.length) throw Error(problems.join("; "));
      const checkTypes = (p: Predicate): void => {
        if (p.kind === "all" || p.kind === "any") p.terms.forEach(checkTypes);
        else if (p.kind === "not") checkTypes(p.term);
        else if (p.kind === "entity") for (const type of p.properties.type ?? []) {
          if (!bedrockEntityType(type)) throw Error(`unsupported target entity ${type}`);
        }
      };
      checkTypes(p);
      return p;
    };
    const damageSource = (raw: unknown): void => {
      const o = object(raw); keys(o, ["source_entity", "direct_entity"], "damage source field");
      if (o.source_entity !== undefined) {
        const source = entity(o.source_entity);
        result.source = result.source ? {kind: "all", terms: [result.source, source]} : source;
      }
      if (o.direct_entity !== undefined) result.direct = entity(o.direct_entity);
    };
    if (c.player !== undefined) result.player = entity(c.player);
    if (trigger === "item_used_on_block" || trigger === "default_block_use" || trigger === "any_block_use") {
      const condition = (raw: unknown) => { const o = object(raw); return String(o.condition ?? o.type).replace(/^minecraft:/, ""); };
      // A list, or all_of since Java 26.3.
      const terms = (raw: unknown): unknown[] => Array.isArray(raw) ? raw.flatMap(terms)
        : condition(raw) === "all_of" ? terms(object(raw).terms ?? []) : [raw];
      const all = c.location === undefined ? [] : terms(c.location);
      const tools = all.filter(raw => condition(raw) === "match_tool").map(object), rest = all.filter(raw => condition(raw) !== "match_tool");
      if (tools.length > 1) throw Error("unsupported repeated match_tool");
      if (tools[0]) {
        keys(tools[0], ["condition", "type", "predicate"]);
        result.item = item(tools[0].predicate ?? {}, mappings, sourceVersion);
      }
      if (rest.length) result.block = entity(rest);
    } else if (c.location !== undefined) {
      const p = readPredicate({condition: "minecraft:location_check", predicate: c.location}, mappings, sourceVersion);
      const problems = predicateProblems(p);
      if (problems.length) throw Error(problems.join("; "));
      result.player = {kind: "all", terms: [...(result.player ? [result.player] : []), p]};
    }
    if (c.entity !== undefined) result.entity = entity(c.entity);
    if (c.damage !== undefined) {
      const damage = object(c.damage); keys(damage, ["source_entity", "type"], "damage field");
      if (damage.source_entity !== undefined) result.source = entity(damage.source_entity);
      if (damage.type !== undefined) damageSource(damage.type);
    }
    if (c.killing_blow !== undefined) damageSource(c.killing_blow);
    if (c.item !== undefined) result.item = item(c.item, mappings, sourceVersion);
    if (c.durability !== undefined) result.durability = bounds(c.durability);
    if (c.delta !== undefined) result.delta = bounds(c.delta);
    if (c.items !== undefined) {
      if (!Array.isArray(c.items)) throw Error("expected items array");
      result.items = c.items.map(v => item(v, mappings, sourceVersion));
    }
    if (trigger === "recipe_crafted") {
      // One recipe ID before `recipes`, which is an ID or a list.
      const recipes = c.recipes ?? c.recipe_id;
      if (recipes === undefined) throw Error("recipe_crafted names no recipe");
      result.recipes = resourceIds(recipes);
      if (c.ingredients !== undefined) {
        if (!Array.isArray(c.ingredients)) throw Error("expected ingredients array");
        result.ingredients = c.ingredients.map(v => item(v, mappings, sourceVersion));
        // Java counts the stack that lies in the cell, which Bedrock does not show.
        if (result.ingredients.some(test => test.count !== undefined)) throw Error("unsupported ingredient count");
      }
    }
    if (c.slots !== undefined) {
      const slots = object(c.slots); keys(slots, ["occupied", "empty", "full"]);
      if (slots.empty !== undefined && sourceVersion !== "26.3") throw Error("empty slot count is only measured for Java 26.3");
      result.slots = Object.fromEntries(Object.entries(slots).map(([k, v]) => [k, bounds(v)]));
    }
    if (trigger === "consume_item") {
      const unsupported = result.item?.items?.filter(id => !isConsumableItem(id));
      if (unsupported?.length) throw Error(`consume_item has no supported Bedrock consumption event for ${unsupported.join(", ")}`);
    }
    return result;
  } catch (e) { return {reason: e instanceof Error ? e.message : String(e)}; }
}
/** The triggers that a command can meet by itself, by command name (#1239). */
const commandTriggers: Partial<Record<string, readonly Trigger[]>> = {
  give: ["inventory_changed"], clear: ["inventory_changed"], item: ["inventory_changed"], loot: ["inventory_changed"],
  damage: ["player_hurt_entity", "player_killed_entity", "entity_hurt_player"], kill: ["player_killed_entity"],
};
/** Whether every selector of the command takes dropped items only. */
const selectsItems = ({nodes}: NonNullable<CommandIR["command"]>): boolean => {
  const selectors = nodes.flatMap(({value}) => value?.kind === "selector" ? [value.selector] : []);
  return selectors.length > 0 && selectors.every(({arguments: args}) =>
    args.some(({key, value, negated}) => key === "type" && !negated && value.kind === "resource" && !value.tag && value.id === "minecraft:item"));
};
/** The advancements a command may achieve by itself. Only a `kill` of dropped items is told apart: Java counts it for no player. */
export function achievableAdvancements(command: NonNullable<CommandIR["command"]>, definitions: ReadonlyMap<string, AdvancementDefinition>): string[] {
  const triggers = commandTriggers[command.name];
  if (!triggers || command.name === "kill" && selectsItems(command)) return [];
  return [...definitions].flatMap(([id, definition]) =>
    Object.values(definition.triggers ?? {}).some(t => "trigger" in t && triggers.includes(t.trigger)) ? [id] : []);
}
const matchItem = (p: ItemTest, stack?: TriggerItem) => !!stack && matchesItem(p, stack) === true;

/** Java takes the first ingredient left that passes each test. */
function holdsAll(ingredients: readonly TriggerItem[], tests: readonly ItemTest[]): boolean {
  const left = [...ingredients];
  return tests.every(test => {
    const at = left.findIndex(stack => matchItem(test, stack));
    if (at >= 0) left.splice(at, 1);
    return at >= 0;
  });
}

/** Player and event conditions are tested when the next criterion is asked for, so a grant in between counts. */
export function* metCriteria(state: RuntimeState, event: AdvancementEvent): Generator<[advancement: string, criterion: string]> {
  const {player} = event, context = playerContext(player);
  const test = (p: Predicate | undefined, entity: RuntimeEntity | undefined) => !p || !!entity && state.predicates.evaluateValue(p, context, state.host, entity) === true;
  for (const [id, definition] of state.advancements.definitions) for (const [criterion, p] of Object.entries(definition.triggers ?? {})) {
    if ("reason" in p || p.trigger !== event.trigger || state.advancements.matches(scoreHolder(player), {[id]: true})
      || state.advancements.matches(scoreHolder(player), {[id]: {[criterion]: true}})) continue;
    if (!test(p.player, player) || !test(p.entity, event.entity) || !test(p.source, event.source) || !test(p.direct, event.direct)
      || p.item && !matchItem(p.item, event.item)) continue;
    if (p.block && !(event.block && state.predicates.evaluateValue(p.block, {...context, position: event.block}, state.host, player) === true)) continue;
    if (p.recipes && !(event.craft && p.recipes.includes(event.craft.recipe) && holdsAll(event.craft.ingredients, p.ingredients ?? []))) continue;
    if (p.durability && !(event.wear && inBounds(event.wear.durability, p.durability)) || p.delta && !(event.wear && inBounds(event.wear.delta, p.delta))) continue;
    if (p.items || p.slots) {
      const inventory = event.inventory;
      if (!inventory) continue;
      const occupied = inventory.filter((s): s is TriggerItem => !!s);
      const slots = {occupied: occupied.length, empty: inventory.length - occupied.length, full: occupied.filter(s => s.count >= s.max).length};
      if (Object.entries(p.slots ?? {}).some(([k, b]) => !inBounds(slots[k as keyof typeof slots], b))) continue;
      if (p.items?.length === 1 ? !matchItem(p.items[0]!, event.item) : p.items?.some(p => !occupied.some(s => matchItem(p, s)))) continue;
    }
    yield [id, criterion];
  }
}
const playerContext = (player: RuntimeEntity) => ({...defaultExecutionContext(), executor: player.id, position: player.position, rotation: player.rotation, dimension: player.dimension});

/** A generator lets rewards/revokes run between criteria, as with Java listeners. */
export function* advancementGrants(state: RuntimeState, event: AdvancementEvent): Generator<{ir: CommandIR; context: ReturnType<typeof defaultExecutionContext>}> {
  const context = playerContext(event.player);
  for (const [id, criterion] of metCriteria(state, event)) {
    const source = `advancement grant @s only ${id} ${criterion}`;
    yield {context, ir: {source, context: [], command: {name: "advancement", nodes: [
      {kind: "literal", name: "grant", start: 0, end: 0},
      {kind: "argument", name: "targets", start: 0, end: 0, value: {kind: "selector", selector: {variable: "s", arguments: []}}},
      {kind: "literal", name: "only", start: 0, end: 0},
      {kind: "argument", name: "advancement", start: 0, end: 0, value: {kind: "resource", id, tag: false}},
      {kind: "argument", name: "criterion", start: 0, end: 0, value: {kind: "string", value: criterion}},
    ]}}};
  }
}
