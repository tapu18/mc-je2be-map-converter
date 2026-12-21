import type { AttributeId, AttributeModifiers, AttributeRecord, EntityAttributes } from "../features/attribute/value.ts";
import type { EntityInitialState } from "../features/entity/initial-state.ts";
import type { SummonInitial } from "../features/entity/summon.ts";
import type { DamageRequest } from "../features/damage/command.ts";
import type { ItemOperation } from "../features/item/command.ts";
import type { PredicateState } from "./predicates.ts";
import type { EquippedItem, EquipmentSlotName } from "./item-predicate.ts";
import type { AdvancementState } from "../features/advancement/state.ts";
import type { LecternBook } from "../features/lectern/placement.ts";
import { matchesEntityName } from "../features/entity/name.ts";
import { matchesEntityNbt, unsupportedSelectorNbt } from "../features/entity_nbt/selector.ts";
import type { ArgumentValue, Coordinate, ItemBlocks, TextFormat, EntitySelector, NbtPathNode, Range } from "../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../command/parser.ts";
import type { CommandResult, ExecutionResult } from "./index.ts";
import type { BedrockBlockState } from "../mappings/mappings.ts";
import type { ContainerPlacement } from "../features/block_nbt/placement.ts";
import type { SignPlacement } from "../features/text/sign.ts";
import type { Scoreboard } from "./scores.ts";
import type { RuntimeState } from "./command.ts";
import type { EntityTypeTags } from "./datapacks.ts";
import type { NbtCompound, NbtTag } from "../nbt/nbt.ts";

import type { EntityField, EntityFieldUpdate } from "../features/entity_nbt/fields.ts";

export type Position = [number, number, number];
export type Rotation = [number, number]; // yaw, pitch
export interface EntityTransform {
  position?: Position;
  rotation?: Rotation;
  motion?: Position;
}

/** Execution source carried independently through function and return frames. */
export interface ExecutionContext {
  executor?: string;
  position: Position;
  rotation: Rotation;
  anchor: "feet" | "eyes";
  dimension: string;
}

/**
 * A host may read attributes when they are first used (#675). Use an entity only within the selection or modifier that
 * produced it, before any command can change the world; resolve it again for later commands.
 */
export interface RuntimeEntity {
  /** Stable ID used for @s and as the score holder for non-player entities. */
  id: string;
  /** A player's name. Other entities are named by their NBT (`matchesEntityName`). */
  name?: string | undefined;
  type: string;
  tags: readonly string[];
  /** Absent for an entity without a team. */
  team?: string;
  /** Supplied for player candidates when the host knows their game mode. */
  gamemode?: "survival" | "creative" | "adventure" | "spectator" | undefined;
  /** Current experience level of a player, when readable. */
  level?: number | undefined;
  position: Position;
  rotation: Rotation;
  dimension: string;
  eyeHeight: number;
  /** Live collision bounds in world coordinates, used by dx/dy/dz selection. */
  boundingBox?: {min: Position; max: Position};
}

export type Block = Extract<ArgumentValue, {kind: "block"}>;
export type Heightmap = "world_surface" | "motion_blocking" | "motion_blocking_no_leaves" | "ocean_floor";
export const entityRelations = ["attacker", "controller", "leasher", "origin", "owner", "passengers", "target", "vehicle"] as const;
export type EntityRelation = typeof entityRelations[number];

/** `entity` is the ID of the new entity, which `execute summon` makes the executor (#963). */
export type SummonResult = ExecutionResult & {entity?: string};
export type BlockNbtRead = NbtCompound | Extract<ExecutionResult, {success: false}> | undefined;

/** Host IDs are namespaced Java IDs. The Bedrock boundary maps the_nether to nether. */
export interface ExecutionHost {
  /** Enumerate entities in the world's current selector traversal order (e.g. @e[sort=arbitrary]). */
  entities(): readonly RuntimeEntity[];
  /** Resolve a fresh snapshot by ID, restricted to the same loaded entities as entities(). */
  entityById?(id: string): RuntimeEntity | undefined;
  random?(): number;
  /** Show a chat message to every player (`random roll`, #947). */
  broadcast?(message: string): void;
  summonEntity?(dimension: string, position: Position, initial: SummonInitial): SummonResult;
  summonInteraction?(dimension: string, position: Position, initial: NbtCompound): SummonResult;
  summonDisplay?(dimension: string, position: Position, type: string, initial: NbtCompound, textFormat?: TextFormat): SummonResult;
  /** `name` is the `CustomName` of `initial`, unless Bedrock cannot hold it. */
  summonMarker?(dimension: string, position: Position, initial: NbtCompound, name?: EntityInitialState["name"]): SummonResult;
  /** Kill one entity as Java would: BE's `kill @s`, except types whose BE kill drops items Java's does not (#709). */
  killEntity?(id: string): ExecutionResult;
  /** BE's world time: the time of day in [0, 24000) and the day count (#737). */
  worldTime?(): {timeOfDay: number; day: number};
  /** The current value of a BE game rule, by its command name (#898), or of a rule the runtime keeps, by its Java ID. */
  gameRule?(name: string): boolean | number | undefined;
  /** Set a Java game rule that BE lacks and the runtime applies itself (#1016). */
  keepGameRule?(id: string, value: number): void;
  entityPredicateFlag?(id: string, flag: string): boolean | undefined;
  /** A Java effect ID on an entity, without `effect` when it is not active. Duration is in ticks, -1 when infinite. */
  readEntityEffect?(id: string, effect: string): {effect?: {amplifier: number; duration: number}} | undefined;
  /**
   * The stack in one slot, without `item` when the slot is empty. Java's equipment predicate never matches an entity that
   * is not living. Types whose slots can only be probed by ID compare `candidates` (Java IDs) and may leave fields out.
   */
  readEntityEquipment?(id: string, slot: EquipmentSlotName, candidates: readonly string[]): {living: boolean; item?: EquippedItem} | {error: string};
  /** A slot by Java's number, or the item a player holds on the cursor. `exists` is false when the entity has no such slot. */
  readEntitySlot?(id: string, slot: number | "cursor"): {exists: boolean; item?: EquippedItem} | {error: string};
  /** The entity a player looks at, as Java's `looking_at` finds it: the nearest one on the view line within 100 blocks, unless a block hides its eyes. */
  lookedAtEntity?(id: string): {entity?: string} | {error: string};
  /** Java ID of the fluid at a position, minecraft:empty without one, or undefined when the position is not loaded. */
  readFluid?(dimension: string, position: Position): string | undefined;
  /** An empty location block constraint still requires a readable block, including valid Y bounds. */
  isBlockLoaded?(dimension: string, position: Position): boolean;
  /**
   * Resolve a live relationship in host order. An absent relationship produces no executors. Undefined means the host
   * cannot tell: BE exposes `target` and `attacker` of interactions (their recorded clicks), not of mobs (#1064).
   */
  relatedEntities?(id: string, relation: EntityRelation): readonly string[] | undefined;
  /** Virtual NBT `Motion` in blocks per tick, or undefined when the host cannot read it (#345). */
  entityMotion?(id: string): Position | undefined;
  /** Virtual NBT `UUID` as Java's four signed ints, or undefined when the host holds no Java UUID for the entity (#345). */
  entityUuid?(id: string): readonly [number, number, number, number] | undefined;
  /** Undefined indicates an unavailable read. An empty result means the Java tag is absent. */
  readEntityField?(id: string, key: EntityField): {value?: NbtTag} | {error: string; writable?: true} | undefined;
  /** The whole virtual NBT of a display entity (#890). Callers must not change it. */
  readDisplayNbt?(id: string): NbtCompound | undefined;
  writeEntityFields?(id: string, fields: EntityFieldUpdate): ExecutionResult;
  /** Apply validated virtual NBT fields to one entity. Players only take a rotation (`rotate`); Java rejects their NBT writes. */
  writeEntityTransform?(id: string, transform: EntityTransform): ExecutionResult;
  /** After a native `tp` that ran as the entity: a painting moves to Java's place on its wall (#1181). */
  settleTeleport?(id: string): void;
  /**
   * Let a player in spectator mode look through `target`, or stop without one (#1137). The player follows the target until
   * it is gone, or the player is moved, changes game mode or sneaks. Spectating the same target again changes nothing.
   */
  spectate?(player: string, target: string | undefined): ExecutionResult;
  /**
   * The attributes that commands changed on a living entity, and the modifiers the game holds on one of its attributes
   * (#961). `nativeMaxHealth` is the maximum health the Bedrock entity has by itself. Undefined when it is unavailable.
   */
  readEntityAttributes?(id: string): {attributes: EntityAttributes; ambient: (attribute: AttributeId) => AttributeModifiers; nativeMaxHealth?: number | undefined} | undefined;
  /** Keep one changed attribute, or forget it without a record, and apply it as far as BE can. */
  writeEntityAttribute?(id: string, attribute: AttributeId, record: AttributeRecord | undefined): ExecutionResult;
  /** Hurt one entity as Java's `damage` does (#962). Fails when the target takes no damage. */
  damageEntity?(id: string, damage: DamageRequest): ExecutionResult;
  /** Resolve paths against live item state, including all matching list elements. */
  readEntityItemNbt?(id: string, path: readonly NbtPathNode[]): {ok: true; values: NbtTag[]} | {ok: false; error: string};
  /** Apply one item field update. An absent value denotes data remove. */
  writeEntityItemNbt?(id: string, path: readonly NbtPathNode[], value: NbtTag | undefined, merge: boolean): ExecutionResult;
  /** Block predicates are delegated as complete BE conditions in a writable phase. */
  nativeBlockConditions?: boolean;
  /** Whether the chain provides a native delegate for this particular block condition. */
  hasNativeBlockCondition?(source: string): boolean;
  /** Return the full block state, including air in loaded positions and block entity data without coordinates. */
  readBlock(dimension: string, position: Position): Block | undefined;
  /** Possible Java states when the host can read a block but conversion may have merged states. */
  readBlockCandidates?(dimension: string, position: Position): readonly Block[] | {success: false; error: string};
  itemCommand?(operation: ItemOperation): ExecutionResult;
  placeLectern?(dimension: string, position: Position, book: LecternBook, keep: boolean): ExecutionResult;
  matchBlock?(dimension: string, position: Position, predicate: BedrockBlockState): boolean | undefined;
  placeSign?(dimension: string, position: Position, sign: SignPlacement): ExecutionResult;
  writeBlock?(dimension: string, position: Position, block: Block): ExecutionResult;
  /**
   * Java-format block entity data exposed by the host, including coordinates when available. Undefined without such data;
   * a failure when the block has data that could not be read now, so that no condition on it may hold (#1033).
   */
  readBlockNbt?(dimension: string, position: Position): BlockNbtRead;
  /**
   * Let `edit` change the NBT of a container, then write the changed slots. A failed edit or an item the host cannot
   * represent leaves the container as it was. `blocks` are those that `can_break` and `can_place_on` of written items name.
   */
  editBlockNbt?(dimension: string, position: Position, edit: (root: NbtCompound) => ExecutionResult, textFormat: TextFormat, blocks?: ItemBlocks): ExecutionResult;
  placeContainer?(dimension: string, position: Position, container: ContainerPlacement, textFormat: TextFormat): ExecutionResult;
  /** Bind the block entity before running the command that supplies the value. */
  blockNbtStore?(dimension: string, position: Position, path: readonly NbtPathNode[]):
    ((value: NbtTag) => ExecutionResult) | Extract<ExecutionResult, {success: false}>;
  /** Current world spawn block, the position of the server's execution source (#800). */
  worldSpawn?(): Position;
  /** Report whether the chunk has reached the loaded state required by Java's execute if loaded. */
  isLoaded?(dimension: string, position: Position): boolean;
  /** Java biome ID, or undefined when the position or mapping is unavailable. */
  readBiome?(dimension: string, position: Position): string | undefined;
  /** Return the first Y above the heightmap surface, or undefined for an unloaded column. */
  heightmapY?(dimension: string, x: number, z: number, heightmap: Heightmap): number | undefined;
  /** Order a mutable candidate list using the host's random source. */
  shuffle?(entities: RuntimeEntity[]): void;
  /**
   * Delegate a terminal command. `origin` is the innermost function line being executed, if any; undefined means the host has no
   * delegate for the command, which the core reports as `unsupported command`.
   */
  showClickText?(ir: CommandIR, context: ExecutionContext): ExecutionResult;
  runNative?(command: NonNullable<CommandIR["command"]>, context: ExecutionContext, source: string, origin?: FunctionLine): CommandResult | undefined;
  /**
   * Run the Bedrock implementation of a function (#1152). Without a return value it gives `noResult()`, like a Java
   * function that ends without `return`.
   */
  bedrockFunction?(id: string, context: ExecutionContext, args: NbtCompound | undefined): ExecutionResult;
  /** Report a failure that the command result does not show (a failed `execute store` target). */
  diagnostic?(message: string): void;
  /**
   * When present, a function line that hits an unsupported construct fails like a Java command that fails at run time,
   * and its function continues with the next line (#679). Called for each such line with the unsupported error.
   * Without it, the unsupported error stops the function, its callers and the tag.
   */
  unsupportedLine?(error: string, source: string, origin: FunctionLine): void;
  /**
   * Diagnostic observer for failed function lines (#905). `line` is 0 and `source` is absent when the function could not be
   * decoded or expanded, so none of its lines ran. Called on every failure, including ones Java maps expect.
   */
  functionFailure?(id: string, line: number, error: string, source?: string): void;
  /** Measurement observer: what one `executeCommand` charged to its budget. Absent in converted worlds (#1135). */
  executionCharged?(instructions: number, branches: number): void;
}

/** A line of a loaded function: its ID and the 1-based line of the .mcfunction file, as in the conversion report (#905). */
export type FunctionLine = { function: string; line: number };

/**
 * The server's execution source, used by `minecraft:load`, `minecraft:tick` and `schedule` functions. Java puts it at the
 * current world spawn with rotation 0 0, whatever rotation the spawn has (#800).
 */
export function defaultExecutionContext(host?: ExecutionHost): ExecutionContext {
  return {position: host?.worldSpawn?.() ?? [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"};
}

export function dimensionId(id: string): string {
  return id === "nether" || id === "minecraft:nether" ? "minecraft:the_nether" : id.includes(":") ? id : `minecraft:${id}`;
}

const bedrockDimensions: ReadonlySet<string> = new Set(["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"]);
/** BE has only the three vanilla dimensions; a Java data pack can define more (#656). */
export const hasBedrockDimension = (id: string): boolean => bedrockDimensions.has(dimensionId(id));

export function dimensionScale(id: string): number {
  return dimensionId(id) === "minecraft:the_nether" ? 8 : 1;
}

export function anchoredPosition(context: ExecutionContext, host?: ExecutionHost): Position {
  const [x, y, z] = context.position;
  const executor = context.anchor === "eyes" && context.executor !== undefined
    ? findEntity(host, context.executor) : undefined;
  return [x, y + (executor?.eyeHeight ?? 0), z];
}

const radians = Math.PI / 180;

export function resolvePosition(node: ParsedNode, source: string, context: ExecutionContext, host?: ExecutionHost): Position {
  const coordinates = (node.value as Extract<ArgumentValue, {kind: "coordinates"}>).coordinates;
  const [x, y, z] = coordinates as [Coordinate, Coordinate, Coordinate];
  if (x.kind === "local") {
    const [yaw, pitch] = context.rotation.map(angle => angle * radians) as Rotation;
    const origin = anchoredPosition(context, host);
    const forward = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const up = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch)];
    const left = [Math.cos(yaw), 0, Math.sin(yaw)];
    return origin.map((value, i) => value + forward[i]! * z.value + up[i]! * y.value + left[i]! * x.value) as Position;
  }
  // Java centers absolute vec3 X/Z tokens that have no decimal point.
  const tokens = source.slice(node.start, node.end).split(" ");
  return coordinates.map((coordinate, i) => coordinate.kind === "relative"
    ? context.position[i]! + coordinate.value
    : coordinate.value + (node.parser === "minecraft:vec3" && i !== 1 && /^-?\d+$/.test(tokens[i] ?? "") ? 0.5 : 0)) as Position;
}

export function facingRotation(from: Position, to: Position): Rotation {
  const [x, y, z] = to.map((value, i) => value - from[i]!) as Position;
  const yaw = Math.atan2(z, x) / radians - 90;
  return [((yaw + 180) % 360 + 360) % 360 - 180, -Math.atan2(y, Math.hypot(x, z)) / radians];
}

export function inRange(value: number, range: Range): boolean {
  return (range.min === undefined || value >= range.min) && (range.max === undefined || value <= range.max);
}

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

/** Resolve one entity by ID through the host's direct lookup, or by enumeration when the host has none (#647). */
export function findEntity(host: ExecutionHost | undefined, id: string): RuntimeEntity | undefined {
  return host?.entityById ? host.entityById(id) : host?.entities().find(entity => entity.id === id);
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
  let entities: readonly RuntimeEntity[];
  if (variable === "s") {
    const id = context.executor;
    const executor = id === undefined ? undefined : findEntity(host, id);
    if (!executor || (playersOnly && executor.type !== "minecraft:player")) return [];
    if (args.length === 0) return [executor];
    entities = [executor];
  } else {
    entities = host?.entities() ?? [];
  }
  playersOnly ||= ["a", "p", "r"].includes(variable);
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
      if (key === "tag" && value.kind === "string") return (value.value ? entity.tags.includes(value.value) : entity.tags.length === 0) !== negated;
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
        const match = matchesEntityNbt(host, entity, value.value);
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
