import type { MappingLookup } from "../../mappings/mappings.ts";
import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { defaultExecutionContext, scoreHolder, type RuntimeEntity } from "../../runtime/context.ts";
import { predicateProblems, readPredicate, type Predicate } from "../../runtime/predicates.ts";
import { bedrockEntityType } from "../../command/bedrock-command-ids.ts";

/** Triggers the runtime grants naturally. The compatibility ledger reads this list. */
export const runtimeTriggers = ["tick", "using_item", "inventory_changed", "location", "consume_item", "player_interacted_with_entity", "player_hurt_entity"] as const;
export type Trigger = typeof runtimeTriggers[number];
type Bounds = number | {min?: number; max?: number};
type ItemTest = {items?: string[]; count?: Bounds};
export type AdvancementTrigger = {trigger: Trigger; player?: Predicate; entity?: Predicate; item?: ItemTest;
  items?: ItemTest[]; slots?: Partial<Record<"occupied" | "empty" | "full", Bounds>>} | {reason: string};
export type TriggerItem = {id: string; count: number; max: number};
export interface AdvancementEvent {
  trigger: Trigger;
  player: RuntimeEntity;
  item?: TriggerItem;
  inventory?: readonly (TriggerItem | undefined)[];
  entity?: RuntimeEntity;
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

const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("expected object");
  return v as Record<string, unknown>;
};
const keys = (v: Record<string, unknown>, allowed: string[]) => {
  for (const key of Object.keys(v)) if (!allowed.includes(key)) throw Error(`unsupported field ${key}`);
};
function bounds(v: unknown): Bounds {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const o = object(v); keys(o, ["min", "max"]);
  if (Object.values(o).some(v => typeof v !== "number" || !Number.isFinite(v))) throw Error("invalid bounds");
  return o as Exclude<Bounds, number>;
}
const matches = (n: number, b: Bounds) => typeof b === "number" ? n === b : (b.min === undefined || n >= b.min) && (b.max === undefined || n <= b.max);
function item(raw: unknown, mappings?: MappingLookup): ItemTest {
  const o = object(raw); keys(o, ["items", "count"]);
  const result: ItemTest = {};
  if (o.items !== undefined) {
    result.items = (Array.isArray(o.items) ? o.items : [o.items]).map(value => {
      if (typeof value !== "string" || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(value)) throw Error("unsupported item ID or tag");
      const id = value.includes(":") ? value : "minecraft:" + value;
      if (!mappings) return id;
      const target = mappings.scriptItem(id);
      if (!target) throw Error(`inexact item mapping ${id}`);
      return target;
    });
  }
  if (o.count !== undefined) result.count = bounds(o.count);
  return result;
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
    if (c.player !== undefined) result.player = entity(c.player);
    if (c.location !== undefined) {
      const p = readPredicate({condition: "minecraft:location_check", predicate: c.location}, mappings, sourceVersion);
      const problems = predicateProblems(p);
      if (problems.length) throw Error(problems.join("; "));
      result.player = {kind: "all", terms: [...(result.player ? [result.player] : []), p]};
    }
    if (c.entity !== undefined) result.entity = entity(c.entity);
    if (c.item !== undefined) result.item = item(c.item, mappings);
    if (c.items !== undefined) {
      if (!Array.isArray(c.items)) throw Error("expected items array");
      result.items = c.items.map(v => item(v, mappings));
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
const matchItem = (p: ItemTest, stack?: TriggerItem) => !!stack && (!p.items || p.items.includes(stack.id)) && (p.count === undefined || matches(stack.count, p.count));

/** A generator lets rewards/revokes run between criteria, as with Java listeners. */
export function* advancementGrants(state: RuntimeState, event: AdvancementEvent): Generator<{ir: CommandIR; context: ReturnType<typeof defaultExecutionContext>}> {
  const {player} = event;
  const context = {...defaultExecutionContext(), executor: player.id, position: player.position, rotation: player.rotation, dimension: player.dimension};
  const test = (p: Predicate, entity = player) => state.predicates.evaluateValue(p, context, state.host, entity) === true;
  for (const [id, definition] of state.advancements.definitions) for (const [criterion, p] of Object.entries(definition.triggers ?? {})) {
    if ("reason" in p || p.trigger !== event.trigger || state.advancements.matches(scoreHolder(player), {[id]: true})
      || state.advancements.matches(scoreHolder(player), {[id]: {[criterion]: true}})) continue;
    if (p.player && !test(p.player) || p.entity && (!event.entity || !test(p.entity, event.entity)) || p.item && !matchItem(p.item, event.item)) continue;
    if (p.items || p.slots) {
      const inventory = event.inventory;
      if (!inventory) continue;
      const occupied = inventory.filter((s): s is TriggerItem => !!s);
      const slots = {occupied: occupied.length, empty: inventory.length - occupied.length, full: occupied.filter(s => s.count >= s.max).length};
      if (Object.entries(p.slots ?? {}).some(([k, b]) => !matches(slots[k as keyof typeof slots], b))) continue;
      if (p.items?.length === 1 ? !matchItem(p.items[0]!, event.item) : p.items?.some(p => !occupied.some(s => matchItem(p, s)))) continue;
    }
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
