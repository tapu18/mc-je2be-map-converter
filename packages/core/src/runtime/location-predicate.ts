import { isEarlierJavaRelease } from "../command/java-release.ts";
import { currentId } from "../command/renamed-ids.ts";
import { vinePart } from "../features/block/vine.ts";
import type { BedrockBlockState, MappingLookup } from "../mappings/mappings.ts";
import type { ExecutionHost, Position } from "./context.ts";
import { bounds, convertsJsonValues, inBounds, keys, object, resourceId, resourceIds, type Bounds } from "./predicate-json.ts";

// Location predicates of location_check and entity_properties (#414, #914), compared with Java in
// scenarios/datapack/predicates and predicate-location-state.

type Fluid = "minecraft:water" | "minecraft:flowing_water" | "minecraft:lava" | "minecraft:flowing_lava" | "minecraft:empty";
const fluids = new Set<string>(["minecraft:water", "minecraft:flowing_water", "minecraft:lava", "minecraft:flowing_lava", "minecraft:empty"]);
const fluidTags: Record<string, Fluid[]> = {"minecraft:water": ["minecraft:water", "minecraft:flowing_water"], "minecraft:lava": ["minecraft:lava", "minecraft:flowing_lava"]};
export interface LocationTest {
  position?: Partial<Record<"x" | "y" | "z", Bounds>>;
  dimension?: string;
  block?: {blocks?: string[]; state: Record<string, string>; bedrock?: BedrockBlockState[]};
  /** Fluid IDs, or an empty object when only the loaded position is tested. */
  fluid?: {ids?: string[]};
}

export function ranges(v: unknown, allowed: string[]): Record<string, Bounds> {
  const o = object(v); keys(o, allowed);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, bounds(v)]));
}

function fluidId(v: unknown): string {
  const id = resourceId(v);
  if (!fluids.has(id)) throw Error(`unsupported fluid ${id}`);
  return id;
}
function fluidTag(v: unknown): string[] {
  const id = resourceId(v);
  return fluidTags[id] ?? (() => { throw Error(`unsupported fluid tag ${id}`); })();
}
/** Java ignores the fields of the other form: `fluid` and `tag` until 1.20.4, `fluids` from 1.20.5 (measured on 1.20.4, 1.21 and 1.21.11). */
function fluid(v: unknown, sourceVersion: string): NonNullable<LocationTest["fluid"]> {
  const o = object(v); keys(o, ["fluid", "tag", "fluids"], "fluid field");
  if (isEarlierJavaRelease(sourceVersion, "1.20.5")) {
    const ids = o.fluid === undefined ? undefined : [fluidId(o.fluid)], tag = o.tag === undefined ? undefined : fluidTag(o.tag);
    const both = ids && tag ? ids.filter(id => tag.includes(id)) : ids ?? tag;
    return both ? {ids: both} : {};
  }
  if (o.fluids === undefined) return {};
  if (typeof o.fluids === "string" && o.fluids.startsWith("#")) return {ids: fluidTag(o.fluids.slice(1))};
  return {ids: (Array.isArray(o.fluids) ? o.fluids : [o.fluids]).map(fluidId)};
}

/** The integer values that a block's property has within the limits. Undefined when all of them are. */
function valuesWithin(id: string, name: string, range: Record<string, unknown>, mappings: MappingLookup): string[] | undefined {
  keys(range, ["min", "max"], "block state range field");
  const limits = [range.min, range.max].map(limit => {
    if (limit === undefined) return;
    if (typeof limit !== "string" && typeof limit !== "number" || !/^\d+$/.test(String(limit))) throw Error("unsupported block state range");
    return String(limit);
  });
  const values = [...new Set(mappings.placementRows(id).flatMap(row => row.java.states[name] ?? []))];
  if (!values.length || values.some(value => !/^\d+$/.test(value))) throw Error("unsupported block state range");
  // Java matches nothing with a limit that the property cannot have.
  if (limits.some(limit => limit !== undefined && !values.includes(limit))) return [];
  const [min = -Infinity, max = Infinity] = limits.map(limit => limit === undefined ? undefined : Number(limit));
  const within = values.filter(value => Number(value) >= min && Number(value) <= max);
  return within.length === values.length ? undefined : within;
}

export function readLocation(v: unknown, mappings?: MappingLookup, sourceVersion = "26.3"): LocationTest {
  const o = object(v); keys(o, ["position", "dimension", "block", "fluid"]);
  const result: LocationTest = {};
  if (o.position !== undefined) result.position = ranges(o.position, ["x", "y", "z"]);
  if (o.dimension !== undefined) result.dimension = resourceId(o.dimension);
  if (o.block !== undefined) {
    const b = object(o.block); keys(b, ["blocks", "state"]);
    const converts = convertsJsonValues(sourceVersion), ranges: [name: string, range: Record<string, unknown>][] = [];
    const state = b.state === undefined ? {} : Object.fromEntries(Object.entries(object(b.state)).flatMap(([name, value]) => {
      if (!converts) return [[name, value]];
      if (typeof value === "number" || typeof value === "boolean") return [[name, String(value)]];
      if (typeof value === "string") return [[name, value]];
      ranges.push([name, object(value)]);
      return [];
    }));
    if (Object.values(state).some(v => typeof v !== "string")) throw Error("unsupported block state range");
    if (ranges.length && !mappings) throw Error("unsupported block state range");
    let blocks = b.blocks === undefined ? undefined : resourceIds(b.blocks).map(id => currentId(id, sourceVersion));
    if (blocks === undefined && (ranges.length || Object.keys(state).length)) throw Error("block state without blocks");
    let bedrock: BedrockBlockState[] | undefined;
    if (mappings) {
      const conditions = (blocks ?? []).map(id => ({id, states: ranges.reduce((states, [name, range]) => {
        const values = valuesWithin(id, name, range, mappings);
        return values ? states.flatMap(one => values.map(value => ({...one, [name]: value}))) : states;
      }, [state as Record<string, string>])}));
      // The stem and the tip of a vine are told apart when the block is read (#1569), which compares single values only.
      if (blocks?.some(vinePart)) {
        if (conditions.some(({states}) => states.some(one => one !== state))) throw Error("unsupported block state range");
      } else bedrock = conditions.flatMap(({id, states}) => states.flatMap(one => {
        const mapped = mappings.blockPredicateTargets(id, one);
        if (mapped.status !== "mapped") throw Error(`block mapping ${id}: ${mapped.status}`);
        return mapped.targets;
      }));
      // No block at all never matches, while no Bedrock state would.
      if (ranges.length) blocks = conditions.filter(({states}) => states.length).map(({id}) => id);
    }
    const block: NonNullable<LocationTest["block"]> = {...(blocks === undefined ? {} : {blocks}), state: state as Record<string, string>, ...(bedrock && {bedrock})};
    result.block = block;
  }
  if (o.fluid !== undefined) result.fluid = fluid(o.fluid, sourceVersion);
  return result;
}

export function matchLocation(p: LocationTest, position: Position, dimension: string, host?: ExecutionHost): boolean | string {
  if (p.dimension && dimension !== p.dimension) return false;
  if (p.position && !Object.entries(p.position).every(([axis, range]) => inBounds(position["xyz".indexOf(axis)]!, range))) return false;
  const at = position.map(Math.floor) as Position;
  if (p.fluid) {
    if (!host?.readFluid) return "location fluid read unavailable";
    const actual = host.readFluid(dimension, at);
    if (actual === undefined || p.fluid.ids && !p.fluid.ids.includes(actual)) return false;
  }
  if (p.block) {
    if (p.block.blocks?.length === 0) return false;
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
