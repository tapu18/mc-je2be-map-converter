import type { CommandIR } from "../command/parser.ts";
import type { MappingLookup } from "../mappings/mappings.ts";
import { findEntity, scoreHolder, type ExecutionContext, type ExecutionHost, type Position, type RuntimeEntity } from "./context.ts";
import { isEarlierJavaRelease } from "../command/java-release.ts";
import { parseSnbt } from "../command/snbt.ts";
import { entityFieldValue } from "../features/entity_nbt/fields.ts";
import { matchesEntityNbt, selectorNbtReadsItems, unsupportedSelectorNbt } from "../features/entity_nbt/selector.ts";
import { sourceStacks } from "../features/entity_nbt/source-stacks.ts";
import { nbt, type NbtCompound, type NbtTag } from "../nbt/nbt.ts";
import { matchesNbt } from "./nbt-path.ts";
import { bedrockEffect } from "../features/effect/ids.ts";
import type { EntityTypeTags } from "./datapacks.ts";
import { equipmentSlots, matchesItem, readEquipmentTest, readSlotsTest, type EquipmentTest, type EquippedItem, type ItemTest, type SlotName, type SlotsTest } from "./item-predicate.ts";
import { matchLocation, ranges, readLocation, type LocationTest } from "./location-predicate.ts";
import { bounds, convertedBoolean, convertsJsonValues, inBounds, keys, number, object, resourceId, type Bounds } from "./predicate-json.ts";
import type { Scoreboard } from "./scores.ts";

const gameModes = ["survival", "creative", "adventure", "spectator"];
/** Fields of `type_specific` for players. An empty one only tests that the entity is a player. */
type PlayerTest = {gamemode?: string[]; level?: Bounds; looking_at?: Properties};
type Properties = {/** Type IDs, or one entity type tag written as `#id`. */ type?: string[];
  distance?: Partial<Record<"x" | "y" | "z" | "absolute" | "horizontal", Bounds>>;
  location?: LocationTest; flags?: Record<string, boolean>; nbt?: string;
  /** The Java version `nbt` was written for, when its form differs from the current one. */ nbtVersion?: string;
  equipment?: EquipmentTest; slots?: SlotsTest; effects?: Record<string, {amplifier?: Bounds; duration?: Bounds}>;
  player?: PlayerTest; vehicle?: Properties; passenger?: Properties};
/** A score limit: an integer, or the score of a fixed holder or of the context entity (no holder). */
type ScoreLimit = number | {holder?: string; objective: string};
type ScoreRange = {min?: ScoreLimit; max?: ScoreLimit};
export type Predicate = {kind: "unsupported"; reason: string} | {kind: "all" | "any"; terms: Predicate[]}
  | {kind: "not"; term: Predicate} | {kind: "reference"; name: string} | {kind: "random"; chance: number}
  | {kind: "location"; location: LocationTest; offset: Position} | {kind: "entity"; properties: Properties}
  | {kind: "scores"; scores: Record<string, ScoreRange>} | {kind: "value"; value: ScoreLimit; range: ScoreRange}
  | {kind: "time"; range: ScoreRange; period?: number};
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
function scoreRange(v: unknown, sourceVersion: string): ScoreRange {
  // The limits of an object are never converted.
  if (typeof v === "string" && /^-?\d+$/.test(v) && convertsJsonValues(sourceVersion)) v = Number(v);
  if (typeof v === "number") { const limit = scoreLimit(v); return {min: limit, max: limit}; }
  const o = object(v); keys(o, ["min", "max"], "score range field");
  return {...(o.min === undefined ? {} : {min: scoreLimit(o.min)}), ...(o.max === undefined ? {} : {max: scoreLimit(o.max)})};
}
/** `type_specific`: `{type, …}` until Java 26.2 and one field per type since. */
function playerTest(raw: unknown, mappings: MappingLookup | undefined, sourceVersion: string): PlayerTest {
  const o = object(raw); keys(o, ["gamemode", "level", "looking_at"], "player field");
  const test: PlayerTest = {};
  if (o.gamemode !== undefined) {
    const modes = Array.isArray(o.gamemode) ? o.gamemode : [o.gamemode];
    if (!modes.every(mode => typeof mode === "string" && gameModes.includes(mode))) throw Error("expected game modes");
    test.gamemode = modes as string[];
  }
  if (o.level !== undefined) test.level = bounds(o.level);
  if (o.looking_at !== undefined) test.looking_at = within("looking_at", () => readProperties(o.looking_at, mappings, sourceVersion));
  return test;
}
function typeSpecific(raw: unknown, mappings: MappingLookup | undefined, sourceVersion: string): PlayerTest | undefined {
  const {type, ...fields} = object(raw);
  // Without a type there is no condition, whatever the other fields are.
  if (type === undefined && convertsJsonValues(sourceVersion)) return;
  const id = resourceId(type);
  if (id !== "minecraft:player") throw Error(`unsupported type ${id}`);
  return playerTest(fields, mappings, sourceVersion);
}
const displayTypeIds = ["minecraft:text_display"];
/** The parsed `nbt` in the current form. `Tags` are compared with the live entity instead. */
function entityNbt(source: string, sourceVersion: string): {tags?: NbtTag; fields: NbtCompound} {
  const parsed = parseSnbt(source);
  if (parsed.type !== "compound") throw Error("expected compound SNBT");
  const fields: NbtCompound = {type: "compound", value: new Map(parsed.value)}, tags = fields.value.get("Tags");
  fields.value.delete("Tags");
  return {...(tags && {tags}), fields: sourceStacks(fields, sourceVersion)};
}
const onlyText = (props: Properties, fields: NbtCompound) => !!props.type?.every(type => displayTypeIds.includes(type)) && [...fields.value.keys()].every(key => key === "text");
function readProperties(raw: unknown, mappings: MappingLookup | undefined, sourceVersion: string): Properties {
  // Since 26.3 the fields are registry IDs, and the type has another name.
  const e = Object.fromEntries(Object.entries(object(raw)).map(([k, v]) => [k === "minecraft:entity_type" ? "type" : k.replace(/^minecraft:/, ""), v]));
  keys(e, ["type", "distance", "location", "flags", "nbt", "equipment", "slots", "effects", "type_specific", "type_specific/player", "vehicle", "passenger"]);
  const properties: Properties = {};
  if (typeof e.type === "string" && e.type.startsWith("#")) properties.type = ["#" + resourceId(e.type.slice(1))];
  else if (e.type !== undefined) properties.type = (Array.isArray(e.type) ? e.type : [e.type]).map(resourceId);
  if (e.distance !== undefined) properties.distance = ranges(e.distance, ["x", "y", "z", "absolute", "horizontal"]);
  if (e.location !== undefined) properties.location = readLocation(e.location, mappings, sourceVersion);
  if (e.flags !== undefined) {
    const raw = object(e.flags);
    const flags = convertsJsonValues(sourceVersion) ? Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, convertedBoolean(v)])) : raw;
    keys(flags, ["is_on_ground", "is_on_fire", "is_sneaking", "is_sprinting", "is_swimming", "is_baby"]);
    if (Object.values(flags).some(v => typeof v !== "boolean")) throw Error("expected boolean flags");
    properties.flags = flags as Record<string, boolean>;
  }
  if (e.equipment !== undefined) properties.equipment = within("equipment", () => readEquipmentTest(e.equipment, mappings, sourceVersion));
  if (e.slots !== undefined) properties.slots = within("slots", () => readSlotsTest(e.slots, mappings, sourceVersion));
  if (e.effects !== undefined) properties.effects = within("effects", () => effects(e.effects));
  if (e.type_specific !== undefined) {
    const player = within("type_specific", () => typeSpecific(e.type_specific, mappings, sourceVersion));
    if (player) properties.player = player;
  }
  if (e["type_specific/player"] !== undefined) properties.player = within("type_specific", () => playerTest(e["type_specific/player"], mappings, sourceVersion));
  for (const relation of ["vehicle", "passenger"] as const) {
    if (e[relation] !== undefined) properties[relation] = within(relation, () => readProperties(e[relation], mappings, sourceVersion));
  }
  if (e.nbt !== undefined) {
    if (typeof e.nbt !== "string") throw Error("expected SNBT");
    const {fields} = entityNbt(e.nbt, sourceVersion);
    const reason = onlyText(properties, fields) ? undefined : unsupportedSelectorNbt({variable: "s", arguments: [{key: "nbt", value: {kind: "nbt", value: fields}, negated: false}]});
    if (reason) throw Error(reason);
    properties.nbt = e.nbt;
    // Before 1.21.5 stacks and texts have other forms, and before 1.21.9 some items have other names. The text is read back with that release's JSON.
    if (isEarlierJavaRelease(sourceVersion, "1.21.9")) properties.nbtVersion = sourceVersion;
  }
  return properties;
}
/** Java takes the integer part of a fractional offset (measured on 1.20.4, 1.21, 1.21.11 and 26.3, #914). */
const offset = (v: unknown) => Math.trunc(number(v ?? 0)) || 0;
/** Loot conditions the runtime evaluates as predicates; `reference` left the Java registry in 26.3. The compatibility ledger reads this list. */
export const runtimeConditions = ["all_of", "any_of", "inverted", "reference", "random_chance", "location_check", "entity_scores", "entity_properties", "int_value_check", "time_check"] as const;
/** Compile only measured projections; unsupported leaves remain failures even under inversion. */
export function readPredicate(raw: unknown, mappings?: MappingLookup, sourceVersion = "26.3"): Predicate {
  try {
    if (typeof raw === "string") return {kind: "reference", name: resourceId(raw)};
    if (Array.isArray(raw)) return {kind: "all", terms: raw.map(v => readPredicate(v, mappings, sourceVersion))};
    const o = object(raw), condition = resourceId(o.condition ?? o.type);
    const check = (...fields: string[]) => keys(o, ["condition", "type", ...fields]);
    // Java 26.3 split value_check by number type and renamed its range.
    const legacyValue = condition === "minecraft:value_check";
    const name = legacyValue ? "int_value_check" : runtimeConditions.find(name => condition === `minecraft:${name}`);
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
        return {kind: "location", location: readLocation(o.predicate ?? {}, mappings, sourceVersion), offset: [offset(o.offsetX), offset(o.offsetY), offset(o.offsetZ)]};
      }
      case "entity_scores":
        check("entity", "scores"); if (o.entity !== "this") throw Error("unsupported entity target");
        return {kind: "scores", scores: within("entity_scores", () =>
          Object.fromEntries(Object.entries(object(o.scores)).map(([objective, range]) => [objective, scoreRange(range, sourceVersion)])))};
      case "entity_properties": {
        check("entity", "predicate"); if (o.entity !== "this") throw Error("unsupported entity target");
        return {kind: "entity", properties: readProperties(o.predicate ?? {}, mappings, sourceVersion)};
      }
      case "int_value_check": {
        const range = legacyValue ? "range" : "test"; check("value", range);
        return {kind: "value", value: scoreLimit(o.value), range: scoreRange(o[range], sourceVersion)};
      }
      case "time_check": {
        check("value", "period", "clock");
        if (o.clock !== undefined && resourceId(o.clock) !== "minecraft:overworld") throw Error(`unsupported clock ${String(o.clock)}`);
        const period = o.period === undefined ? undefined : number(o.period);
        if (period !== undefined && !(Number.isInteger(period) && period > 0)) throw Error("expected positive integer period");
        return {kind: "time", range: scoreRange(o.value, sourceVersion), ...(period !== undefined && {period})};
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
const javaVersionNbt = new WeakMap<Properties, ReturnType<typeof entityNbt>>();
/** Definitions are immutable, so the NBT is parsed once. */
function parsedNbt(props: Properties): ReturnType<typeof entityNbt> {
  let parsed = javaVersionNbt.get(props);
  if (!parsed) javaVersionNbt.set(props, parsed = entityNbt(props.nbt!, props.nbtVersion ?? "26.3"));
  return parsed;
}
/** A range matches when any of its slots does. An entity without the slot never matches. */
function matchesSlots(host: ExecutionHost | undefined, e: RuntimeEntity, slots: SlotName[] | "container", test: ItemTest): Result {
  const names = slots === "container" ? Array.from({length: 54}, (_, i) => i) : slots;
  for (const slot of names) {
    let item: EquippedItem | undefined;
    if (typeof slot === "number" || slot === "cursor") {
      const read = host?.readEntitySlot?.(e.id, slot) ?? {error: "host cannot read entity slots"};
      if ("error" in read) return read.error;
      // Slots are numbered from 0, so none follows the first missing one.
      if (!read.exists) return false;
      item = read.item;
    } else {
      const read = host?.readEntityEquipment?.(e.id, slot, test.items ?? []) ?? {error: "host cannot read entity equipment"};
      if ("error" in read) return read.error;
      if (!read.living) return false;
      item = read.item;
    }
    const result = matchesItem(test, item);
    if (result !== false) return result;
  }
  return false;
}
export class PredicateState {
  readonly definitions = new Map<string, Predicate>();
  entityTypeTags: EntityTypeTags | undefined;
  private readonly scores: Scoreboard | undefined;
  constructor(scores?: Scoreboard) { this.scores = scores; }
  /** State read through references (`tag x`, `score x`, `items`), for the converter's shared-state analysis. */
  stateReads(id: string | Predicate): {state: string; holder?: string}[] {
    const reads = new Map<string, {state: string; holder?: string}>(), seen = new Set<string>();
    const add = (state: string, holder?: string) => reads.set(JSON.stringify([state, holder]), {state, ...(holder === undefined ? {} : {holder})});
    const limits = (range: ScoreRange) => { for (const limit of [range.min, range.max]) if (typeof limit === "object") add(`score ${limit.objective}`, limit.holder); };
    const visitEntity = (props: Properties): void => {
      if (props.equipment || props.slots) add("items");
      for (const nested of [props.player?.looking_at, props.vehicle, props.passenger]) if (nested) visitEntity(nested);
      if (!props.nbt) return;
      const {tags, fields} = parsedNbt(props);
      if (selectorNbtReadsItems(fields)) add("items");
      if (tags?.type === "list") for (const tag of tags.value) if (tag.type === "string") add(`tag ${tag.value}`);
    };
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
          limits(range);
        }
      } else if (p.kind === "time") limits(p.range);
      else if (p.kind === "value") {
        limits({min: p.value}); limits(p.range);
      } else if (p.kind === "entity") visitEntity(p.properties);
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
    const target = () => entity ?? (context.executor === undefined ? undefined : findEntity(host, context.executor));
    /** Whether an integer is in the range. Java's score provider yields 0 when the holder has no score. */
    const limit = (value: ScoreLimit, holder: string | undefined): number => {
      if (typeof value === "number") return value;
      const name = value.holder ?? holder;
      return name === undefined ? 0 : this.scores!.get(name, value.objective) ?? 0;
    };
    const inRange = (value: number, {min, max}: ScoreRange, holder: string | undefined) =>
      (min === undefined || value >= limit(min, holder)) && (max === undefined || value <= limit(max, holder));
    const holderOf = (e: RuntimeEntity | undefined) => e && scoreHolder(e);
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
          const e = target();
          if (!e) return false;
          const scores = this.scores;
          if (!scores) return "scoreboard unavailable";
          const holder = scoreHolder(e);
          return Object.entries(p.scores).every(([objective, range]) => {
            const score = scores.get(holder, objective);
            return score !== undefined && inRange(score, range, holder);
          });
        }
        case "value": {
          if (!this.scores) return "scoreboard unavailable";
          const holder = holderOf(target());
          return inRange(limit(p.value, holder), p.range, holder);
        }
        case "time": {
          const time = host?.worldTime?.();
          if (!time) return "world time unavailable";
          if (!this.scores) return "scoreboard unavailable";
          const ticks = time.day * 24000 + time.timeOfDay;
          return inRange(p.period === undefined ? ticks : ticks % p.period, p.range, holderOf(target()));
        }
        case "entity": {
          const e = target();
          return e ? this.matchesEntity(p.properties, e, context, host) : false;
        }
      }
    };
    return test(p);
  }

  private matchesType(types: string[], type: string): Result {
    const tag = types[0]?.startsWith("#") ? types[0].slice(1) : undefined;
    if (tag === undefined) return types.includes(type);
    const members = this.entityTypeTags?.tags.get(tag);
    if (!members) return `entity type tag unavailable: ${tag}`;
    // Bedrock has fewer boat types, so one can stand for Java types that differ here.
    const matches = (this.entityTypeTags!.aliases.get(type) ?? [type]).map(id => members.has(id));
    return matches.every(match => match === matches[0]) ? matches[0]! : `Java entity type unavailable for ${type}`;
  }

  /** Distances are measured from the position of the context, also for the entities a condition leads to. */
  private matchesEntity(props: Properties, e: RuntimeEntity, context: ExecutionContext, host: ExecutionHost | undefined): Result {
    if (props.type) { const r = this.matchesType(props.type, e.type); if (r !== true) return r; }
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
    for (const {slots, test} of props.slots ?? []) {
      const r = matchesSlots(host, e, slots, test);
      if (r !== true) return r;
    }
    if (props.player) { const r = this.matchesPlayer(props.player, e, context, host); if (r !== true) return r; }
    for (const [key, relation] of [["vehicle", "vehicle"], ["passenger", "passengers"]] as const) {
      const nested = props[key];
      if (!nested) continue;
      if (!host?.relatedEntities) return `entity ${relation} unavailable`;
      let found = false;
      for (const id of host.relatedEntities(e.id, relation) ?? []) {
        const related = findEntity(host, id), r = related ? this.matchesEntity(nested, related, context, host) : false;
        if (typeof r === "string") return r;
        if (found = r) break;
      }
      if (!found) return false;
    }
    if (props.nbt) {
      const {tags, fields} = parsedNbt(props), looseLists = isEarlierJavaRelease(props.nbtVersion ?? "26.3", "1.20.5") || undefined;
      if (tags && !matchesNbt(nbt.compound({Tags: nbt.list("string", e.tags.map(nbt.string))}), nbt.compound({Tags: tags}), looseLists)) return false;
      if (fields.value.size && onlyText(props, fields)) {
        const display = host?.readDisplayNbt?.(e.id);
        if (!display) return "unsupported entity NBT: text is unavailable from the host";
        const text = entityFieldValue("text", display.value.get("text"), isEarlierJavaRelease(props.nbtVersion ?? "26.3", "1.21.5") ? "json" : "snbt");
        return !!text && matchesNbt(text, fields.value.get("text")!, looseLists);
      }
      return matchesEntityNbt(host, e, fields, looseLists);
    }
    return true;
  }

  private matchesPlayer(test: PlayerTest, e: RuntimeEntity, context: ExecutionContext, host: ExecutionHost | undefined): Result {
    if (e.type !== "minecraft:player") return false;
    if (test.gamemode) {
      if (e.gamemode === undefined) return "player game mode unavailable";
      if (!test.gamemode.includes(e.gamemode)) return false;
    }
    if (test.level !== undefined) {
      if (e.level === undefined) return "player level unavailable";
      if (!inBounds(e.level, test.level)) return false;
    }
    if (!test.looking_at) return true;
    const seen = host?.lookedAtEntity?.(e.id);
    if (!seen) return "looked at entity unavailable";
    if ("error" in seen) return seen.error;
    const target = seen.entity === undefined ? undefined : findEntity(host, seen.entity);
    return target ? this.matchesEntity(test.looking_at, target, {...context, position: e.position, dimension: e.dimension}, host) : false;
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
