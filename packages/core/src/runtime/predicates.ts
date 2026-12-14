import type { CommandIR } from "../command/parser.ts";
import type { BedrockBlockState, MappingLookup } from "../mappings/mappings.ts";
import { findEntity, scoreHolder, type ExecutionContext, type ExecutionHost, type Position, type RuntimeEntity } from "./context.ts";
import { isEarlierJavaRelease } from "../command/java-release.ts";
import { parseSnbt } from "../command/snbt.ts";
import { legacySelectorNbt } from "../features/entity_nbt/equipment.ts";
import { matchesEntityNbt, selectorNbtReadsItems, unsupportedSelectorNbt } from "../features/entity_nbt/selector.ts";
import { nbt, type NbtCompound } from "../nbt/nbt.ts";
import { matchesNbt } from "./nbt-path.ts";
import { bedrockEffect } from "../features/effect/ids.ts";
import { equipmentSlots, matchesItem, readEquipmentTest, type EquipmentTest } from "./item-predicate.ts";
import { bounds, inBounds, keys, number, object, resourceId, resourceIds, type Bounds } from "./predicate-json.ts";
import type { Scoreboard } from "./scores.ts";

type Location = {position?: Partial<Record<"x" | "y" | "z", Bounds>>; dimension?: string;
  block?: {blocks?: string[]; state: Record<string, string>; bedrock?: BedrockBlockState[]}};
type Properties = {type?: string[]; distance?: Partial<Record<"x" | "y" | "z" | "absolute" | "horizontal", Bounds>>;
  location?: Location; flags?: Record<string, boolean>; nbt?: string;
  /** `nbt` was written for Java 1.21.4 or earlier. */ legacyNbt?: true;
  equipment?: EquipmentTest; effects?: Record<string, {amplifier?: Bounds; duration?: Bounds}>};
/** A score limit: an integer, or the score of a fixed holder or of the context entity (no holder). */
type ScoreLimit = number | {holder?: string; objective: string};
type ScoreRange = {min?: ScoreLimit; max?: ScoreLimit};
export type Predicate = {kind: "unsupported"; reason: string} | {kind: "all" | "any"; terms: Predicate[]}
  | {kind: "not"; term: Predicate} | {kind: "reference"; name: string} | {kind: "random"; chance: number}
  | {kind: "location"; location: Location; offset: Position} | {kind: "entity"; properties: Properties}
  | {kind: "scores"; scores: Record<string, ScoreRange>};
function ranges(v: unknown, allowed: string[]): Record<string, Bounds> {
  const o = object(v); keys(o, allowed);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, bounds(v)]));
}
function location(v: unknown, mappings?: MappingLookup): Location {
  const o = object(v); keys(o, ["position", "dimension", "block"]);
  const result: Location = {};
  if (o.position !== undefined) result.position = ranges(o.position, ["x", "y", "z"]);
  if (o.dimension !== undefined) result.dimension = resourceId(o.dimension);
  if (o.block !== undefined) {
    const b = object(o.block); keys(b, ["blocks", "state"]);
    const state = b.state === undefined ? {} : object(b.state);
    if (Object.values(state).some(v => typeof v !== "string")) throw Error("unsupported block state range");
    const blocks = b.blocks === undefined ? undefined : resourceIds(b.blocks);
    const block: NonNullable<Location["block"]> = {...(blocks === undefined ? {} : {blocks}), state: state as Record<string, string>};
    if (blocks === undefined && Object.keys(state).length) throw Error("block state without blocks");
    if (mappings) block.bedrock = (blocks ?? []).map(id => {
      const mapped = mappings.blockPredicate(id, block.state);
      if (mapped.status !== "mapped") throw Error(`block mapping ${id}: ${mapped.status}`);
      return mapped.target;
    });
    result.block = block;
  }
  return result;
}
/** Name the condition a rejected field belongs to. */
function within<T>(part: string, read: () => T): T {
  try { return read(); } catch (e) { throw Error(`${part}: ${e instanceof Error ? e.message : String(e)}`); }
}
function effects(v: unknown): NonNullable<Properties["effects"]> {
  const entries = Object.entries(object(v));
  if (!entries.length) throw Error("unsupported empty condition");
  return Object.fromEntries(entries.map(([key, raw]) => {
    const effect = resourceId(key);
    // Bedrock never has the other effects, so a false result would hide the missing one.
    if (!bedrockEffect(effect)) throw Error(`no Bedrock effect for ${effect}`);
    const o = object(raw); keys(o, ["amplifier", "duration"], "effect field");
    return [effect, {...(o.amplifier === undefined ? {} : {amplifier: bounds(o.amplifier)}), ...(o.duration === undefined ? {} : {duration: bounds(o.duration)})}];
  }));
}
function scoreLimit(v: unknown): ScoreLimit {
  if (typeof v === "number") {
    if (!Number.isInteger(v)) throw Error("unsupported noninteger score limit");
    return v;
  }
  const o = object(v);
  if (o.type === undefined || resourceId(o.type) !== "minecraft:score") throw Error(`unsupported score limit provider ${String(o.type)}`);
  keys(o, ["type", "target", "score"], "score provider field");
  if (typeof o.score !== "string") throw Error("expected score provider objective");
  if (o.target === "this") return {objective: o.score};
  const target = object(o.target), type = resourceId(target.type);
  if (type === "minecraft:fixed" && typeof target.name === "string") { keys(target, ["type", "name"]); return {holder: target.name, objective: o.score}; }
  if (type === "minecraft:context" && target.target === "this") { keys(target, ["type", "target"]); return {objective: o.score}; }
  throw Error("unsupported score provider target");
}
function scoreRange(v: unknown): ScoreRange {
  if (typeof v === "number") { const limit = scoreLimit(v); return {min: limit, max: limit}; }
  const o = object(v); keys(o, ["min", "max"], "score range field");
  return {...(o.min === undefined ? {} : {min: scoreLimit(o.min)}), ...(o.max === undefined ? {} : {max: scoreLimit(o.max)})};
}
/** Loot conditions the runtime evaluates as predicates; `reference` left the Java registry in 26.3. The compatibility ledger reads this list. */
export const runtimeConditions = ["all_of", "any_of", "inverted", "reference", "random_chance", "location_check", "entity_scores", "entity_properties"] as const;
/** Compile only measured projections; unsupported leaves remain failures even under inversion. */
export function readPredicate(raw: unknown, mappings?: MappingLookup, sourceVersion = "26.3"): Predicate {
  try {
    if (typeof raw === "string") return {kind: "reference", name: resourceId(raw)};
    if (Array.isArray(raw)) return {kind: "all", terms: raw.map(v => readPredicate(v, mappings, sourceVersion))};
    const o = object(raw), condition = resourceId(o.condition ?? o.type);
    const check = (...fields: string[]) => keys(o, ["condition", "type", ...fields]);
    const name = runtimeConditions.find(name => condition === `minecraft:${name}`);
    switch (name) {
      case "all_of": case "any_of":
        check("terms");
        if (o.terms === undefined) throw Error("expected terms");
        const terms = Array.isArray(o.terms) ? o.terms : [o.terms];
        return {kind: name === "all_of" ? "all" : "any", terms: terms.map(v => readPredicate(v, mappings, sourceVersion))};
      case "inverted": check("term"); return {kind: "not", term: readPredicate(o.term, mappings, sourceVersion)};
      case "reference": check("name"); return {kind: "reference", name: resourceId(o.name)};
      case "random_chance": {
        check("chance"); const chance = number(o.chance);
        if (chance < 0 || chance > 1) throw Error("chance outside [0, 1]");
        return {kind: "random", chance};
      }
      case "location_check": {
        check("predicate", "offsetX", "offsetY", "offsetZ");
        const offset = [o.offsetX ?? 0, o.offsetY ?? 0, o.offsetZ ?? 0].map(number) as Position;
        if (!offset.every(Number.isInteger)) throw Error("noninteger location offset");
        return {kind: "location", location: location(o.predicate ?? {}, mappings), offset};
      }
      case "entity_scores":
        check("entity", "scores"); if (o.entity !== "this") throw Error("unsupported entity target");
        return {kind: "scores", scores: within("entity_scores", () =>
          Object.fromEntries(Object.entries(object(o.scores)).map(([objective, range]) => [objective, scoreRange(range)])))};
      case "entity_properties": {
        check("entity", "predicate"); if (o.entity !== "this") throw Error("unsupported entity target");
        const source = object(o.predicate ?? {});
        const aliases: Record<string, string> = {"minecraft:entity_type": "type", "minecraft:distance": "distance", "minecraft:location": "location", "minecraft:flags": "flags", "minecraft:nbt": "nbt",
          "minecraft:equipment": "equipment", "minecraft:effects": "effects"};
        const e = Object.fromEntries(Object.entries(source).map(([k, v]) => [aliases[k] ?? k, v]));
        keys(e, ["type", "distance", "location", "flags", "nbt", "equipment", "effects"]);
        const properties: Properties = {};
        if (e.type !== undefined) properties.type = resourceIds(e.type);
        if (e.distance !== undefined) properties.distance = ranges(e.distance, ["x", "y", "z", "absolute", "horizontal"]);
        if (e.location !== undefined) properties.location = location(e.location, mappings);
        if (e.flags !== undefined) {
          const flags = object(e.flags); keys(flags, ["is_on_ground", "is_on_fire", "is_sneaking", "is_sprinting", "is_swimming", "is_baby"]);
          if (Object.values(flags).some(v => typeof v !== "boolean")) throw Error("expected boolean flags");
          properties.flags = flags as Record<string, boolean>;
        }
        if (e.equipment !== undefined) properties.equipment = within("equipment", () => readEquipmentTest(e.equipment, mappings, sourceVersion));
        if (e.effects !== undefined) properties.effects = within("effects", () => effects(e.effects));
        if (e.nbt !== undefined) {
          if (typeof e.nbt !== "string") throw Error("expected SNBT");
          const parsed = parseSnbt(e.nbt);
          if (parsed.type !== "compound") throw Error("expected compound SNBT");
          const reason = unsupportedSelectorNbt({variable: "s", arguments: [{key: "nbt", value: {kind: "nbt", value: {...parsed, value: new Map([...parsed.value].filter(([k]) => k !== "Tags"))}}, negated: false}]});
          if (reason) throw Error(reason);
          properties.nbt = e.nbt;
          if (parsed.value.has("Inventory") && isEarlierJavaRelease(sourceVersion, "1.21.5")) properties.legacyNbt = true;
        }
        return {kind: "entity", properties};
      }
      case undefined: throw Error(`unsupported condition ${condition}`);
    }
  } catch (e) { return {kind: "unsupported", reason: e instanceof Error ? e.message : String(e)}; }
}
export function predicateProblems(p: Predicate, definitions?: ReadonlyMap<string, Predicate>, stack: string[] = []): string[] {
  if (p.kind === "unsupported") return [p.reason];
  if (p.kind === "all" || p.kind === "any") return p.terms.flatMap(t => predicateProblems(t, definitions, stack));
  if (p.kind === "not") return predicateProblems(p.term, definitions, stack);
  if (p.kind === "reference" && definitions) {
    const target = definitions.get(p.name);
    return stack.includes(p.name) ? [`cyclic predicate ${p.name}`] : !target ? [`missing predicate ${p.name}`]
      : predicateProblems(target, definitions, [...stack, p.name]);
  }
  return [];
}
type Result = boolean | string;
function matchLocation(p: Location, position: Position, dimension: string, host?: ExecutionHost): Result {
  if (p.dimension && dimension !== p.dimension) return false;
  if (p.position && !Object.entries(p.position).every(([axis, range]) => inBounds(position["xyz".indexOf(axis)]!, range))) return false;
  if (p.block) {
    if (p.block.blocks?.length === 0) return false;
    const at = position.map(Math.floor) as Position;
    if (p.block.bedrock && host?.matchBlock) {
      if (!p.block.bedrock.length) return host.isBlockLoaded?.(dimension, at) ?? "location block read unavailable";
      const values = p.block.bedrock.map(b => host.matchBlock!(dimension, at, b));
      return values.includes(undefined) ? false : values.some(Boolean);
    }
    const actual = host?.readBlock(dimension, at);
    return !!actual && (p.block.blocks === undefined || p.block.blocks.includes(actual.id))
      && Object.entries(p.block.state).every(([k, v]) => actual.states[k] === v);
  }
  return true;
}
export class PredicateState {
  readonly definitions = new Map<string, Predicate>();
  private readonly scores: Scoreboard | undefined;
  constructor(scores?: Scoreboard) { this.scores = scores; }
  /** State read through references (`tag x`, `score x`, `items`), for the converter's shared-state analysis. */
  stateReads(id: string | Predicate): {state: string; holder?: string}[] {
    const reads = new Map<string, {state: string; holder?: string}>(), seen = new Set<string>();
    const add = (state: string, holder?: string) => reads.set(JSON.stringify([state, holder]), {state, ...(holder === undefined ? {} : {holder})});
    const visit = (p: Predicate): void => {
      if (p.kind === "reference") {
        if (seen.has(p.name)) return;
        seen.add(p.name);
        const next = this.definitions.get(p.name);
        if (next) visit(next);
      } else if (p.kind === "all" || p.kind === "any") p.terms.forEach(visit);
      else if (p.kind === "not") visit(p.term);
      else if (p.kind === "scores") {
        for (const [objective, range] of Object.entries(p.scores)) {
          add(`score ${objective}`);
          for (const limit of [range.min, range.max]) if (typeof limit === "object") add(`score ${limit.objective}`, limit.holder);
        }
      } else if (p.kind === "entity") {
        if (p.properties.equipment) add("items");
        if (!p.properties.nbt) return;
        const pattern = parseSnbt(p.properties.nbt) as NbtCompound;
        if (selectorNbtReadsItems(pattern)) add("items");
        const list = pattern.value.get("Tags");
        if (list?.type === "list") for (const tag of list.value) if (tag.type === "string") add(`tag ${tag.value}`);
      }
    };
    const p = typeof id === "string" ? this.definitions.get(id) : id;
    if (p) visit(p);
    return [...reads.values()];
  }
  evaluate(id: string, context: ExecutionContext, host?: ExecutionHost, entity?: RuntimeEntity): Result {
    const p = this.definitions.get(id);
    if (!p) return `missing predicate ${id}`;
    return this.evaluateValue(p, context, host, entity, [id]);
  }
  evaluateValue(p: Predicate, context: ExecutionContext, host?: ExecutionHost, entity?: RuntimeEntity, stack: string[] = []): Result {
    const errors = predicateProblems(p, this.definitions, stack);
    if (errors.length) return errors.join("; ");
    const test = (p: Predicate): Result => {
      switch (p.kind) {
        case "unsupported": return p.reason;
        case "reference": return test(this.definitions.get(p.name)!);
        case "not": { const r = test(p.term); return typeof r === "string" ? r : !r; }
        case "all": case "any": {
          for (const term of p.terms) {
            const r = test(term); if (typeof r === "string") return r;
            if (p.kind === "all" && !r) return false;
            if (p.kind === "any" && r) return true;
          }
          return p.kind === "all";
        }
        case "random": return (host?.random?.() ?? Math.random()) < p.chance;
        case "location": return matchLocation(p.location, context.position.map((v, i) => v + p.offset[i]!) as Position, context.dimension, host);
        case "scores": {
          const e = entity ?? (context.executor === undefined ? undefined : findEntity(host, context.executor));
          if (!e) return false;
          const scores = this.scores;
          if (!scores) return "scoreboard unavailable";
          const holder = scoreHolder(e);
          // Java's score provider yields 0 when the holder has no score.
          const value = (limit: ScoreLimit) => typeof limit === "number" ? limit : scores.get(limit.holder ?? holder, limit.objective) ?? 0;
          return Object.entries(p.scores).every(([objective, {min, max}]) => {
            const score = scores.get(holder, objective);
            return score !== undefined && (min === undefined || score >= value(min)) && (max === undefined || score <= value(max));
          });
        }
        case "entity": {
          const e = entity ?? (context.executor === undefined ? undefined : findEntity(host, context.executor));
          if (!e) return false;
          const props = p.properties;
          if (props.type && !props.type.includes(e.type)) return false;
          if (props.distance) {
            if (context.dimension !== e.dimension) return false;
            const [x, y, z] = e.position.map((v, i) => Math.abs(v - context.position[i]!)) as Position;
            const values = {x, y, z, absolute: Math.hypot(x, y, z), horizontal: Math.hypot(x, z)};
            if (!Object.entries(props.distance).every(([k, b]) => inBounds(values[k as keyof typeof values], b))) return false;
          }
          if (props.location) { const r = matchLocation(props.location, e.position, e.dimension, host); if (r !== true) return r; }
          for (const [key, value] of Object.entries(props.flags ?? {})) {
            const actual = host?.entityPredicateFlag?.(e.id, key);
            if (actual === undefined) return `entity flag unavailable: ${key}`;
            if (actual !== value) return false;
          }
          for (const [effect, test] of Object.entries(props.effects ?? {})) {
            const read = host?.readEntityEffect?.(e.id, effect);
            if (!read) return `entity effect unavailable: ${effect}`;
            if (!read.effect || test.amplifier !== undefined && !inBounds(read.effect.amplifier, test.amplifier)
              || test.duration !== undefined && !inBounds(read.effect.duration, test.duration)) return false;
          }
          for (const slot of equipmentSlots) {
            const test = props.equipment?.[slot];
            if (!test) continue;
            const read = host?.readEntityEquipment?.(e.id, slot, test.items ?? []) ?? {error: "host cannot read entity equipment"};
            if ("error" in read) return read.error;
            if (!read.living) return false;
            const result = matchesItem(test, read.item);
            if (result !== true) return result;
          }
          if (props.nbt) {
            const pattern = parseSnbt(props.nbt) as NbtCompound;
            const tags = pattern.value.get("Tags");
            if (tags && !matchesNbt(nbt.compound({Tags: nbt.list("string", e.tags.map(nbt.string))}), nbt.compound({Tags: tags}))) return false;
            pattern.value.delete("Tags");
            return matchesEntityNbt(host, e, props.legacyNbt ? legacySelectorNbt(pattern) : pattern);
          }
          return true;
        }
      }
    };
    return test(p);
  }
}

/** Named predicate reads, including selector arguments and nested return commands. */
export function predicateReferences(ir: CommandIR): string[] {
  const ids = ir.context.flatMap(step => ["if", "unless"].includes(step.kind) && step.nodes[0]?.name === "predicate"
    && step.nodes[1]?.value?.kind === "resource" ? [step.nodes[1].value.id] : []);
  for (const node of [...ir.context.flatMap(s => s.nodes), ...(ir.command?.nodes ?? [])]) {
    if (node.value?.kind !== "selector") continue;
    for (const arg of node.value.selector.arguments) if (arg.key === "predicate" && arg.value.kind === "resource") ids.push(arg.value.id);
  }
  if (ir.command?.run) ids.push(...predicateReferences(ir.command.run));
  return [...new Set(ids)];
}
