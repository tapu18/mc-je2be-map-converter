import type { ArgumentValue, EntitySelector, Range } from "../command/arguments.ts";
import type { AdvancementState } from "../features/advancement/state.ts";
import { matchesEntityName } from "../features/entity/name.ts";
import { matchesEntityNbt, unsupportedSelectorNbt } from "../features/entity_nbt/selector.ts";
import type { RuntimeState } from "./command.ts";
import type { EntityTypeTags } from "./datapacks.ts";
import { findEntity, hasTag, type ExecutionContext, type ExecutionHost, type Position, type Rotation, type RuntimeEntity } from "./execution-host.ts";
import type { ExecutionResult } from "./index.ts";
import { dimensionId, inRange } from "./position.ts";
import type { PredicateState } from "./predicates.ts";
import type { Scoreboard } from "./scores.ts";

type EntityTarget = Extract<ArgumentValue, {kind: "selector" | "name"}>;
const positionKeys = ["x", "y", "z"] as const;

/** The first selector argument that the runtime cannot evaluate. Unreadable `nbt=` fields are {@link unsupportedSelectorNbt}'s. */
export function unsupportedSelectorArgument(selector: EntitySelector): EntitySelector["arguments"][number] | undefined {
  return selector.arguments.find(({key, value}) => !supportsSelectorArgument(key, value));
}

function supportsSelectorArgument(key: string, value: EntitySelector["arguments"][number]["value"]): boolean {
  if (["x", "y", "z", "dx", "dy", "dz", "limit"].includes(key)) return value.kind === "number";
  if (key === "type") return value.kind === "resource";
  if (key === "predicate") return value.kind === "resource" && !value.tag;
  if (key === "tag" || key === "name" || key === "team") return value.kind === "string";
  if (key === "gamemode") return value.kind === "string" && ["survival", "creative", "adventure", "spectator"].includes(value.value);
  if (key === "advancements") return value.kind === "advancements";
  if (key === "scores") return value.kind === "scores";
  if (key === "nbt") return value.kind === "nbt" && value.value.type === "compound";
  if (key === "sort") return value.kind === "string" && ["arbitrary", "nearest", "furthest", "random"].includes(value.value);
  return ["distance", "level", "x_rotation", "y_rotation"].includes(key) && value.kind === "range";
}

function supportsSelector(selector: EntitySelector): boolean {
  return !unsupportedSelectorNbt(selector) && !unsupportedSelectorArgument(selector);
}

export function entityTarget(value?: ArgumentValue): EntityTarget | undefined {
  return value?.kind === "name" || (value?.kind === "selector" && supportsSelector(value.selector)) ? value : undefined;
}

type SelectionFailure = Extract<ExecutionResult, {success: false}>;
const unsupportedSelection: SelectionFailure = {success: false, error: "unsupported entity selection"};

function wrapDegrees(value: number): number {
  const degrees = Math.fround(value) % 360;
  if (degrees >= 180) return degrees - 360;
  if (degrees < -180) return degrees + 360;
  return degrees;
}

function inRotationRange(value: number, range: Range): boolean {
  // Java defaults to 0 and 359 before wrapping both endpoints.
  const min = wrapDegrees(range.min ?? 0);
  const max = wrapDegrees(range.max ?? 359);
  const angle = wrapDegrees(value);
  return min > max ? angle >= min || angle <= max : angle >= min && angle <= max;
}

export function selectRuntimeEntities(state: RuntimeState, context: ExecutionContext, target: EntityTarget, playersOnly = false) {
  return selectEntities(state.host, context, target, state.scores, state.advancements, playersOnly, state.predicates, state.entityTypeTags);
}

/** A failure means the selection could not be evaluated. An empty array means no matches. */
export function selectEntities(host: ExecutionHost | undefined, context: ExecutionContext, target: EntityTarget, scores?: Scoreboard, advancements?: AdvancementState, playersOnly = false, predicates?: PredicateState, entityTypeTags?: EntityTypeTags): RuntimeEntity[] | SelectionFailure {
  if (target.kind === "name") return (host?.entities() ?? []).filter(entity => entity.type === "minecraft:player"
    ? entity.id === target.value || entity.name === target.value : !playersOnly && entity.id === target.value);
  const rejection = unsupportedSelectorNbt(target.selector);
  if (rejection) return {success: false, error: rejection};
  const {variable, arguments: args} = target.selector;
  const level = args.find(arg => arg.key === "level")?.value;
  if (level) playersOnly = true;
  const typeTags = args.flatMap(({key, value, negated}) => key === "type" && value.kind === "resource" && value.tag
    ? [{negated, members: entityTypeTags?.tags.get(value.id)}] : []);
  if (!entityTypeTags && typeTags.length) {
    return {success: false, error: "unsupported entity selection: entity type tags unavailable"};
  }
  const nbtFilters = args.filter(arg => arg.key === "nbt");
  if (!scores && args.some(({value}) => value.kind === "scores" && Object.keys(value.scores).length > 0)) return unsupportedSelection;
  if (!advancements && args.some(({value}) => value.kind === "advancements" && Object.keys(value.advancements).length > 0)) return unsupportedSelection;
  playersOnly ||= ["a", "p", "r"].includes(variable);
  let entities: readonly RuntimeEntity[];
  if (variable === "s") {
    const id = context.executor;
    const executor = id === undefined ? undefined : findEntity(host, id);
    if (!executor || (playersOnly && executor.type !== "minecraft:player")) return [];
    if (args.length === 0) return [executor];
    entities = [executor];
  } else {
    // Narrow the enumeration to what the filter below requires anyway (#1281).
    const tags: string[] = [], without: string[] = [];
    for (const {key, value, negated} of args) if (key === "tag" && value.kind === "string" && value.value) (negated ? without : tags).push(value.value);
    const type = args.flatMap(({key, value, negated}) => key === "type" && value.kind === "resource" && !value.tag && !negated ? [value.id] : [])[0];
    const players = playersOnly || type === "minecraft:player";
    entities = host?.entities(players || tags.length || without.length || type !== undefined
      ? {tags, playersOnly: players, ...(type !== undefined && !players && {type}), ...(without.length && {without})} : undefined) ?? [];
  }
  const origin = [...context.position] as Position;
  let worldLimited = false;
  const deltas: (number | undefined)[] = [undefined, undefined, undefined];
  let sort = variable === "p" || variable === "n" ? "nearest" : variable === "r" ? "random" : "arbitrary";
  let limit = ["p", "r", "s", "n"].includes(variable) ? 1 : Infinity;
  for (const {key, value} of args) {
    if (key === "sort" && value.kind === "string") sort = value.value;
    if (key === "limit" && value.kind === "number") limit = value.value;
    if (key === "distance") worldLimited = true;
    for (const [axis, name] of ["dx", "dy", "dz"].entries()) {
      if (key === name && value.kind === "number") { deltas[axis] = value.value; worldLimited = true; }
    }
    for (const [axis, name] of positionKeys.entries()) {
      if (key === name && value.kind === "number") { origin[axis] = value.value; worldLimited = true; }
    }
  }

  // Java includes one block beyond either signed extent; omitted axes have extent zero.
  const volume = deltas.some(value => value !== undefined) ? {
    min: origin.map((value, i) => value + Math.min(0, deltas[i] ?? 0)),
    max: origin.map((value, i) => value + Math.max(0, deltas[i] ?? 0) + 1),
  } : undefined;
  const distanceSquared = (entity: RuntimeEntity) => entity.position.reduce((sum, value, i) => sum + (value - origin[i]!) ** 2, 0);
  let found = entities.filter(entity => {
    if (playersOnly && entity.type !== "minecraft:player") return false;
    if (variable !== "s" && worldLimited && dimensionId(entity.dimension) !== context.dimension) return false;
    return args.every(({key, value, negated}) => {
      if (key === "type" && value.kind === "resource") {
        return value.tag || (entity.type === value.id) !== negated;
      }
      if (key === "tag" && value.kind === "string") return (value.value ? hasTag(entity, value.value) : entity.tags.length === 0) !== negated;
      if (key === "team" && value.kind === "string") return ((entity.team ?? "") === value.value) !== negated;
      if (key === "gamemode" && value.kind === "string") {
        return entity.type === "minecraft:player" && entity.gamemode !== undefined && (entity.gamemode === value.value) !== negated;
      }
      if (key === "scores" && value.kind === "scores") {
        const holder = scoreHolder(entity);
        return Object.entries(value.scores).every(([objective, range]) => {
          const score = scores?.get(holder, objective);
          return score !== undefined && inRange(score, range);
        });
      }
      if (key === "advancements" && value.kind === "advancements") {
        return !Object.keys(value.advancements).length || (entity.type === "minecraft:player"
          && advancements?.matches(scoreHolder(entity), value.advancements) === true);
      }
      if (key === "distance" && value.kind === "range") return inRange(Math.sqrt(distanceSquared(entity)), value.range);
      return true;
    });
  });
  // After the plain filters: a name is read from the entity's NBT, and only candidates may fail the selection.
  for (const {key, value, negated} of args) {
    if (key !== "name" || value.kind !== "string") continue;
    const matching: RuntimeEntity[] = [];
    for (const entity of found) {
      const matches = matchesEntityName(host, entity, value.value);
      if (typeof matches === "object") return {success: false, error: matches.error};
      if (matches !== negated) matching.push(entity);
    }
    found = matching;
  }
  if (typeTags.length) {
    const matching: RuntimeEntity[] = [];
    for (const entity of found) {
      const types = entityTypeTags?.aliases.get(entity.type) ?? [entity.type];
      const matches = (type: string) => typeTags.every(({members, negated}) => (members?.has(type) === true) !== negated);
      const count = types.filter(matches).length;
      if (count === types.length) matching.push(entity);
      else if (count > 0) return {success: false, error: `unsupported entity selection: Java entity type unavailable for ${entity.type}`};
    }
    found = matching;
  }
  const rotations = args.flatMap(({key, value}) => value.kind === "range" && (key === "x_rotation" || key === "y_rotation")
    ? [{axis: key === "x_rotation" ? 1 : 0, range: value.range}] : []);
  if (rotations.length) {
    const matching: RuntimeEntity[] = [];
    const unavailable: SelectionFailure = {success: false, error: "unsupported entity selection: entity rotation unavailable"};
    for (const entity of found) {
      let rotation: Rotation;
      try { rotation = entity.rotation; } catch { return unavailable; }
      if (!rotation?.every(Number.isFinite)) return unavailable;
      if (rotations.every(({axis, range}) => inRotationRange(rotation[axis]!, range))) matching.push(entity);
    }
    found = matching;
  }
  if (level?.kind === "range") {
    const matching: RuntimeEntity[] = [];
    for (const entity of found) {
      const value = entity.level;
      if (value === undefined || !Number.isInteger(value) || value < 0) {
        return {success: false, error: "unsupported entity selection: player experience level unavailable"};
      }
      if (inRange(value, level.range)) matching.push(entity);
    }
    found = matching;
  }
  if (volume) {
    let missingBounds = false;
    found = found.filter(entity => {
      const box = entity.boundingBox;
      if (!box) { missingBounds = true; return false; }
      return volume.min.every((min, i) => box.max[i]! > min && box.min[i]! < volume.max[i]!);
    });
    if (missingBounds) return {success: false, error: "entity collision bounds unavailable"};
  }
  if (nbtFilters.length) {
    const matching: RuntimeEntity[] = [];
    for (const entity of found) {
      let matches = true;
      for (const {value, negated} of nbtFilters) {
        if (value.kind !== "nbt" || value.value.type !== "compound") return unsupportedSelection;
        const match = matchesEntityNbt(host, entity, value.value, value.looseLists);
        if (typeof match === "string") {
          const error = match.startsWith("unsupported entity NBT:") ? match : `unsupported entity NBT: ${match}`;
          return {success: false, error};
        }
        if (match === negated) { matches = false; break; }
      }
      if (matches) matching.push(entity);
    }
    found = matching;
  }
  const predicateFilters = args.filter(arg => arg.key === "predicate");
  if (predicateFilters.length) {
    const matching: RuntimeEntity[] = [];
    for (const entity of found) {
      let matches = true;
      for (const {value, negated} of predicateFilters) {
        if (value.kind !== "resource" || !predicates) return unsupportedSelection;
        // Selector loot context has the candidate as both this_entity and origin.
        const result = predicates.evaluate(value.id, {...context, executor: entity.id, position: entity.position, dimension: entity.dimension}, host, entity);
        if (typeof result === "string") return {success: false, error: `unsupported predicate: ${result}`};
        if (result === negated) { matches = false; break; }
      }
      if (matches) matching.push(entity);
    }
    found = matching;
  }
  // Arbitrary order and equal-distance ties retain the host's traversal order.
  // Apply the limit to the ordered candidates, including after a host shuffle.
  if (sort === "nearest" || sort === "furthest") {
    const sign = sort === "nearest" ? 1 : -1;
    found.sort((a, b) => sign * (distanceSquared(a) - distanceSquared(b)));
  } else if (sort === "random" && found.length > 1) {
    if (!host?.shuffle) return unsupportedSelection;
    host.shuffle(found);
  }
  return found.slice(0, limit);
}

export function scoreHolder(entity: RuntimeEntity): string {
  return entity.type === "minecraft:player" ? entity.name ?? entity.id : entity.id;
}
