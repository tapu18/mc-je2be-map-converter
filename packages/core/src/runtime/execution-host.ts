import type { ArgumentValue, ItemBlocks, NbtPathNode, TextFormat } from "../command/arguments.ts";
import type { CommandIR } from "../command/parser.ts";
import type { AttributeId, AttributeModifiers, AttributeRecord, EntityAttributes } from "../features/attribute/value.ts";
import type { ContainerPlacement } from "../features/block_nbt/placement.ts";
import type { DamageRequest } from "../features/damage/command.ts";
import type { EntityInitialState } from "../features/entity/initial-state.ts";
import type { FallingJavaBlock } from "../features/entity/special-summon.ts";
import type { SummonInitial } from "../features/entity/summon.ts";
import type { EntityField, EntityFieldUpdate } from "../features/entity_nbt/fields.ts";
import type { ItemOperation } from "../features/item/command.ts";
import type { LecternBook } from "../features/lectern/placement.ts";
import type { SignPlacement } from "../features/text/sign.ts";
import type { BedrockBlockCheck } from "../mappings/mappings.ts";
import type { NbtCompound, NbtTag } from "../nbt/nbt.ts";
import type { CommandResult, ExecutionResult } from "./index.ts";
import type { EquippedItem, EquipmentSlotName } from "./item-predicate.ts";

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

/** What a selection requires of every entity it can match: each of `tags`, none of `without`, being a player with `playersOnly`, and the Java `type`. */
export interface EntityHint { tags: readonly string[]; playersOnly: boolean; type?: string; without?: readonly string[] }

/** The reward function of an advancement that a command achieved, and what it runs as. */
export type RewardCall = {id: string; context: ExecutionContext};

/** Host IDs are namespaced Java IDs. The Bedrock boundary maps the_nether to nether. */
/** How an item field update was written. */
export interface ItemNbtWrite {
  textFormat?: TextFormat | undefined;
  /** The Bedrock blocks of `can_break` and `can_place_on` in the command. */
  blocks?: ItemBlocks | undefined;
  /** An edit that `value` alone does not describe, such as `append`. It gets a root with the field and returns the changes or an error. */
  edit?: ((root: NbtCompound) => number | string) | undefined;
}

export interface ExecutionHost {
  /**
   * Enumerate entities in the world's current selector traversal order (e.g. @e[sort=arbitrary]). With `hint`, the host
   * may leave out entities that do not meet it; the selection still checks every condition itself (#1281).
   */
  entities(hint?: EntityHint): readonly RuntimeEntity[];
  /** Resolve a fresh snapshot by ID, restricted to the same loaded entities as entities(). */
  entityById?(id: string): RuntimeEntity | undefined;
  random?(): number;
  /**
   * The rewards of the advancements that the command just run achieved through what it did to the world, in Java's order.
   * The progress is already granted. The executor asks after every command and runs them before the next one (#1239).
   */
  takeRewards?(): readonly RewardCall[];
  /** Show a chat message to every player (`random roll`, #947). */
  broadcast?(message: string): void;
  summonEntity?(dimension: string, position: Position, initial: SummonInitial): SummonResult;
  summonInteraction?(dimension: string, position: Position, initial: NbtCompound): SummonResult;
  /** `passenger` is the mob that rides the display (#1426). */
  summonDisplay?(dimension: string, position: Position, type: string, initial: NbtCompound, textFormat?: TextFormat, passenger?: SummonInitial): SummonResult;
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
  /** The Java block of a falling block (#1423), or undefined for another type. An error when nothing tells which block it is. */
  readFallingBlock?(id: string): FallingJavaBlock | {error: string} | undefined;
  /** The whole virtual NBT of a display entity (#890). Callers must not change it. */
  readDisplayNbt?(id: string): NbtCompound | undefined;
  writeEntityFields?(id: string, fields: EntityFieldUpdate): ExecutionResult;
  /** Apply validated virtual NBT fields to one entity. Players only take a rotation (`rotate`); Java rejects their NBT writes. */
  writeEntityTransform?(id: string, transform: EntityTransform): ExecutionResult;
  /**
   * After a native `tp` that ran as the entity: a painting moves to Java's place on its wall (#1181). `moved` tells that
   * the `tp` moved the entity itself and not only others, which sets Java's `OnGround` (#1481).
   */
  settleTeleport?(id: string, moved: boolean): void;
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
  /** A player's level and the whole points within it, as Bedrock shows them (#550). Undefined when unavailable. */
  readExperience?(id: string): {level: number; points: number} | undefined;
  /** Replace a player's level and points. The level is at most `bedrockMaxLevel` and the points below the level's need. */
  writeExperience?(id: string, level: number, points: number): ExecutionResult;
  /** Hurt one entity as Java's `damage` does (#962). Fails when the target takes no damage. */
  damageEntity?(id: string, damage: DamageRequest): ExecutionResult;
  /**
   * Resolve paths against live item state, including all matching list elements. `whole` also lists the name, the lore and the
   * enchantments of a dropped item, so that a copy through storage keeps them (#1497).
   */
  readEntityItemNbt?(id: string, path: readonly NbtPathNode[], whole?: {textFormat: TextFormat | undefined}): {ok: true; values: NbtTag[]} | {ok: false; error: string};
  /** Apply one item field update. An absent value denotes data remove. */
  writeEntityItemNbt?(id: string, path: readonly NbtPathNode[], value: NbtTag | undefined, merge: boolean, options?: ItemNbtWrite): ExecutionResult;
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
  matchBlock?(dimension: string, position: Position, predicate: BedrockBlockCheck): boolean | undefined;
  placeSign?(dimension: string, position: Position, sign: SignPlacement): ExecutionResult;
  writeBlock?(dimension: string, position: Position, block: Block): ExecutionResult;
  /**
   * Java-format block entity data exposed by the host, including coordinates when available. Undefined without such data;
   * a failure when the block has data that could not be read now, so that no condition on it may hold (#1033).
   * With `shared`, the caller only reads the result, so the host may return the value it gave before (#1320).
   */
  readBlockNbt?(dimension: string, position: Position, shared?: boolean): BlockNbtRead;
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
   * `setblock`, `fill` and `clone` lines without `execute` follow each other from here on, or no longer do: called before the
   * first of them, and before the next other line or at the end of the execution (#1692). Nothing reads the world in between.
   */
  blockWriteRun?(open: boolean): void;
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
  /** Measurement observer: a function (or a function of a tag) is about to run. Absent in converted worlds (#1300). */
  functionStarted?(id: string): void;
}

/** A line of a loaded function: its ID and the 1-based line of the .mcfunction file, as in the conversion report (#905). */
export type FunctionLine = { function: string; line: number };

/** Resolve one entity by ID through the host's direct lookup, or by enumeration when the host has none (#647). */
export function findEntity(host: ExecutionHost | undefined, id: string): RuntimeEntity | undefined {
  return host?.entityById ? host.entityById(id) : host?.entities().find(entity => entity.id === id);
}
