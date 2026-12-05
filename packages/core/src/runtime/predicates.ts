import type { CommandIR } from "../command/parser.ts";
import type { BedrockBlockState, MappingLookup } from "../mappings/mappings.ts";
import { findEntity, type ExecutionContext, type ExecutionHost, type Position, type RuntimeEntity } from "./context.ts";
import { parseSnbt } from "../command/snbt.ts";
import { unsupportedSelectorNbt, matchesEntityNbt } from "../features/entity_nbt/selector.ts";
import { nbt, type NbtCompound } from "../nbt/nbt.ts";
import { matchesNbt } from "./nbt-path.ts";

type Bounds = number | {min?: number; max?: number};
type Location = {position?: Partial<Record<"x" | "y" | "z", Bounds>>; dimension?: string;
  block?: {blocks?: string[]; state: Record<string, string>; bedrock?: BedrockBlockState[]}};
type Properties = {type?: string[]; distance?: Partial<Record<"x" | "y" | "z" | "absolute" | "horizontal", Bounds>>;
  location?: Location; flags?: Record<string, boolean>; nbt?: string};
export type Predicate = {kind: "unsupported"; reason: string} | {kind: "all" | "any"; terms: Predicate[]}
  | {kind: "not"; term: Predicate} | {kind: "reference"; name: string} | {kind: "random"; chance: number}
  | {kind: "location"; location: Location; offset: Position} | {kind: "entity"; properties: Properties};
const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("expected object");
  return v as Record<string, unknown>;
};
const keys = (v: Record<string, unknown>, allowed: string[]) => {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw Error(`unsupported field ${k}`);
};
const id = (v: unknown): string => {
  if (typeof v !== "string" || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(v)) throw Error("unsupported resource ID or tag");
  return v.includes(":") ? v : `minecraft:${v}`;
};
const ids = (v: unknown) => (Array.isArray(v) ? v : [v]).map(id);
const number = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw Error("expected finite number");
  return v;
};
function bounds(v: unknown): Bounds {
  if (typeof v === "number") return number(v);
  const o = object(v); keys(o, ["min", "max"]);
  return {...(o.min === undefined ? {} : {min: number(o.min)}), ...(o.max === undefined ? {} : {max: number(o.max)})};
}
const matches = (v: number, b: Bounds) => typeof b === "number" ? v === b : (b.min === undefined || v >= b.min) && (b.max === undefined || v <= b.max);
function ranges(v: unknown, allowed: string[]): Record<string, Bounds> {
  const o = object(v); keys(o, allowed);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, bounds(v)]));
}
function location(v: unknown, mappings?: MappingLookup): Location {
  const o = object(v); keys(o, ["position", "dimension", "block"]);
  const result: Location = {};
  if (o.position !== undefined) result.position = ranges(o.position, ["x", "y", "z"]);
  if (o.dimension !== undefined) result.dimension = id(o.dimension);
  if (o.block !== undefined) {
    const b = object(o.block); keys(b, ["blocks", "state"]);
    const state = b.state === undefined ? {} : object(b.state);
    if (Object.values(state).some(v => typeof v !== "string")) throw Error("unsupported block state range");
    const blocks = b.blocks === undefined ? undefined : ids(b.blocks);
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
/** Compile only measured projections; unsupported leaves remain failures even under inversion. */
export function readPredicate(raw: unknown, mappings?: MappingLookup): Predicate {
  try {
    if (typeof raw === "string") return {kind: "reference", name: id(raw)};
    if (Array.isArray(raw)) return {kind: "all", terms: raw.map(v => readPredicate(v, mappings))};
    const o = object(raw), condition = id(o.condition ?? o.type);
    const check = (...fields: string[]) => keys(o, ["condition", "type", ...fields]);
    switch (condition) {
      case "minecraft:all_of": case "minecraft:any_of":
        check("terms");
        if (o.terms === undefined) throw Error("expected terms");
        const terms = Array.isArray(o.terms) ? o.terms : [o.terms];
        return {kind: condition === "minecraft:all_of" ? "all" : "any", terms: terms.map(v => readPredicate(v, mappings))};
      case "minecraft:inverted": check("term"); return {kind: "not", term: readPredicate(o.term, mappings)};
      case "minecraft:reference": check("name"); return {kind: "reference", name: id(o.name)};
      case "minecraft:random_chance": {
        check("chance"); const chance = number(o.chance);
        if (chance < 0 || chance > 1) throw Error("chance outside [0, 1]");
        return {kind: "random", chance};
      }
      case "minecraft:location_check": {
        check("predicate", "offsetX", "offsetY", "offsetZ");
        const offset = [o.offsetX ?? 0, o.offsetY ?? 0, o.offsetZ ?? 0].map(number) as Position;
        if (!offset.every(Number.isInteger)) throw Error("noninteger location offset");
        return {kind: "location", location: location(o.predicate ?? {}, mappings), offset};
      }
      case "minecraft:entity_properties": {
        check("entity", "predicate"); if (o.entity !== "this") throw Error("unsupported entity target");
        const source = object(o.predicate ?? {});
        const aliases: Record<string, string> = {"minecraft:entity_type": "type", "minecraft:distance": "distance", "minecraft:location": "location", "minecraft:flags": "flags", "minecraft:nbt": "nbt"};
        const e = Object.fromEntries(Object.entries(source).map(([k, v]) => [aliases[k] ?? k, v]));
        keys(e, ["type", "distance", "location", "flags", "nbt"]);
        const properties: Properties = {};
        if (e.type !== undefined) properties.type = ids(e.type);
        if (e.distance !== undefined) properties.distance = ranges(e.distance, ["x", "y", "z", "absolute", "horizontal"]);
        if (e.location !== undefined) properties.location = location(e.location, mappings);
        if (e.flags !== undefined) {
          const flags = object(e.flags); keys(flags, ["is_on_ground", "is_on_fire", "is_sneaking", "is_sprinting", "is_swimming", "is_baby"]);
          if (Object.values(flags).some(v => typeof v !== "boolean")) throw Error("expected boolean flags");
          properties.flags = flags as Record<string, boolean>;
        }
        if (e.nbt !== undefined) {
          if (typeof e.nbt !== "string") throw Error("expected SNBT");
          const parsed = parseSnbt(e.nbt);
          if (parsed.type !== "compound") throw Error("expected compound SNBT");
          const reason = unsupportedSelectorNbt({variable: "s", arguments: [{key: "nbt", value: {kind: "nbt", value: {...parsed, value: new Map([...parsed.value].filter(([k]) => k !== "Tags"))}}, negated: false}]});
          if (reason) throw Error(reason);
          properties.nbt = e.nbt;
        }
        return {kind: "entity", properties};
      }
      default: throw Error(`unsupported condition ${condition}`);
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
  if (p.position && !Object.entries(p.position).every(([axis, range]) => matches(position["xyz".indexOf(axis)]!, range))) return false;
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
  /** Literal NBT tags read through references, for the converter's shared-state analysis. */
  tagReads(id: string): string[] {
    const tags = new Set<string>(), seen = new Set<string>();
    const visit = (p: Predicate): void => {
      if (p.kind === "reference") {
        if (seen.has(p.name)) return;
        seen.add(p.name);
        const next = this.definitions.get(p.name);
        if (next) visit(next);
      } else if (p.kind === "all" || p.kind === "any") p.terms.forEach(visit);
      else if (p.kind === "not") visit(p.term);
      else if (p.kind === "entity" && p.properties.nbt) {
        const pattern = parseSnbt(p.properties.nbt) as NbtCompound;
        const list = pattern.value.get("Tags");
        if (list?.type === "list") for (const tag of list.value) if (tag.type === "string") tags.add(tag.value);
      }
    };
    const p = this.definitions.get(id);
    if (p) visit(p);
    return [...tags];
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
        case "entity": {
          const e = entity ?? (context.executor === undefined ? undefined : findEntity(host, context.executor));
          if (!e) return false;
          const props = p.properties;
          if (props.type && !props.type.includes(e.type)) return false;
          if (props.distance) {
            if (context.dimension !== e.dimension) return false;
            const [x, y, z] = e.position.map((v, i) => Math.abs(v - context.position[i]!)) as Position;
            const values = {x, y, z, absolute: Math.hypot(x, y, z), horizontal: Math.hypot(x, z)};
            if (!Object.entries(props.distance).every(([k, b]) => matches(values[k as keyof typeof values], b))) return false;
          }
          if (props.location) { const r = matchLocation(props.location, e.position, e.dimension, host); if (r !== true) return r; }
          for (const [key, value] of Object.entries(props.flags ?? {})) {
            const actual = host?.entityPredicateFlag?.(e.id, key);
            if (actual === undefined) return `entity flag unavailable: ${key}`;
            if (actual !== value) return false;
          }
          if (props.nbt) {
            const pattern = parseSnbt(props.nbt) as NbtCompound;
            const tags = pattern.value.get("Tags");
            if (tags && !matchesNbt(nbt.compound({Tags: nbt.list("string", e.tags.map(nbt.string))}), nbt.compound({Tags: tags}))) return false;
            pattern.value.delete("Tags");
            return matchesEntityNbt(host, e, pattern);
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
