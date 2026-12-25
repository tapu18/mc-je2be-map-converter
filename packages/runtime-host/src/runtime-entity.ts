import { dimensionId, javaEntityType, type EntityRelation, type Position, type Rotation, type RuntimeEntity } from "@je2be/core/host";
import { GameMode, type Entity, type Player, type Vector3 } from "@minecraft/server";
import { entityRotation } from "./entity-nbt.ts";
import { heldRelation } from "./entity-state.ts";
import { clickedPlayer } from "./interaction.ts";
import { riderLocation, vehicleOf } from "./passengers.ts";

// コアに渡すエンティティの見え方と、エンティティ間の関係の解決（#634 で host.ts から分割）。

export const dimensions = ["overworld", "nether", "the_end"];
const gameModes: Record<GameMode, NonNullable<RuntimeEntity["gamemode"]>> = {
  [GameMode.Survival]: "survival",
  [GameMode.Creative]: "creative",
  [GameMode.Adventure]: "adventure",
  [GameMode.Spectator]: "spectator",
};

/**
 * Java's `target` is what a mob attacks and `attacker` is what last hurt a living entity; stable Script API has neither.
 * Interactions answer from their recorded clicks (#1064), and entities without the relation in Java have none.
 */
function clickRelation(entity: Entity, relation: "target" | "attacker"): readonly (Entity | undefined)[] | undefined {
  if (entity.typeId === "je2be:interaction") return [clickedPlayer(entity, relation === "target" ? "interaction" : "attack")];
  if (relation === "target" && (entity.typeId === "minecraft:player" || entity.typeId === "minecraft:armor_stand")) return [];
  return entity.getComponent("minecraft:health") ? undefined : [];
}

/** Undefined when Bedrock cannot tell. */
export function relatedEntities(entity: Entity, relation: EntityRelation): readonly (Entity | undefined)[] | undefined {
  switch (relation) {
    case "target": case "attacker": return clickRelation(entity, relation);
    case "passengers": return entity.getComponent("minecraft:rideable")?.getRiders() ?? [];
    case "vehicle": return [vehicleOf(entity)];
    case "leasher": return [entity.getComponent("minecraft:leashable")?.leashHolder];
    case "origin": return [entity.getComponent("minecraft:projectile")?.owner ?? heldRelation(entity, "origin")];
    case "owner": return [entity.getComponent("minecraft:is_tamed")?.tamedToPlayer
      ?? entity.getComponent("minecraft:tameable")?.tamedToPlayer
      ?? entity.getComponent("minecraft:tamemount")?.tamedToPlayer ?? heldRelation(entity, "owner")];
    case "controller": {
      const rideable = entity.getComponent("minecraft:rideable");
      if (!rideable || rideable.controllingSeat !== 0) return [];
      const first = rideable.getRiders()[0];
      // Bedrock does not expose Java's mob-specific passenger control rules.
      if (entity.typeId === "minecraft:boat" || entity.typeId === "minecraft:chest_boat") {
        return first?.typeId === "minecraft:player" ? [first] : [];
      }
      return [];
    }
  }
}

/** Java's eye height where Bedrock's head location differs: 1.679 for an armor stand (#948). Other types: #801. */
const javaEyeHeights: Readonly<Record<string, number>> = {"minecraft:armor_stand": 1.7775};

/** What the roster has read of an entity and keeps current (#1505). */
export interface KnownEntity { readonly type: string; readonly tags: string[] }

/**
 * Each attribute is read from BE when a selector or modifier first uses it, then kept for the object (#675). Reading every
 * attribute up front cost about 13 µs per enumerated candidate and 20 µs per @s lookup (#663). A listed object is
 * used only within the selection or modifier that produced it, and one looked up by ID is kept only until something may
 * change an entity (`EntityRoster`), so a first-use read sees the same state as a read at selection. Getters live on the prototype: an object literal with a closure per attribute
 * cost about 7 µs per candidate to build and made the next runCommand slower (#675).
 */
class LazyEntity implements RuntimeEntity {
  readonly dimension: string;
  #entity: Entity;
  #known: KnownEntity | undefined;
  #location: Vector3 | undefined;
  #id: string | undefined;
  #typeId: string | undefined;
  #type: string | undefined;
  #tags: string[] | undefined;
  #position: Position | undefined;
  #rotation: Rotation | undefined;
  #eyeHeight: number | undefined;
  #boundingBox: {min: Position; max: Position} | undefined;
  #player: {name: string; gamemode: RuntimeEntity["gamemode"]} | null | undefined;

  constructor(entity: Entity, dimension: string, location?: Vector3, id?: string, known?: KnownEntity) {
    this.#entity = entity;
    this.#known = known;
    this.dimension = dimensionId(dimension);
    this.#location = location;
    this.#id = id;
  }

  get id() { return this.#id ??= this.#entity.id; }
  get type() { return this.#type ??= this.#known?.type ?? javaEntityType(this.#typeId ??= this.#entity.typeId); }
  get tags() { return this.#tags ??= this.#known?.tags ?? this.#entity.getTags(); }
  get position(): Position {
    if (!this.#position) {
      const {x, y, z} = riderLocation(this.#entity, this.id) ?? this.#location ?? this.#entity.location;
      this.#position = [x, y, z];
    }
    return this.#position;
  }
  get rotation(): Rotation {
    if (!this.#rotation) {
      const {x: pitch, y: yaw} = entityRotation(this.#entity);
      this.#rotation = [yaw, pitch];
    }
    return this.#rotation;
  }
  get eyeHeight() { return this.#eyeHeight ??= javaEyeHeights[this.type] ?? this.#entity.getHeadLocation().y - this.position[1]; }
  get boundingBox() {
    if (!this.#boundingBox) {
      const {center, extent} = this.#entity.getAABB();
      const rider = riderLocation(this.#entity, this.id);
      if (rider) {
        const {x, y, z} = this.#entity.location;
        center.x += rider.x - x;
        center.y += rider.y - y;
        center.z += rider.z - z;
      }
      this.#boundingBox = {
        min: [center.x - extent.x, center.y - extent.y, center.z - extent.z],
        max: [center.x + extent.x, center.y + extent.y, center.z + extent.z],
      };
    }
    return this.#boundingBox;
  }
  get name() { return this.#playerState()?.name; }
  get gamemode() { return this.#playerState()?.gamemode; }
  get level() {
    if ((this.#typeId ??= this.#entity.typeId) !== "minecraft:player") return undefined;
    try { return (this.#entity as Player).level; }
    catch { return undefined; }
  }
  #playerState() {
    if (this.#player === undefined) {
      const player = (this.#typeId ??= this.#entity.typeId) === "minecraft:player" ? this.#entity as Player : undefined;
      this.#player = player ? {name: player.name, gamemode: gameModes[player.getGameMode()]} : null;
    }
    return this.#player ?? undefined;
  }
  /** What later uses of this object take without asking BE (#1517). Reads nothing that was not read before. */
  kept(): Partial<RuntimeEntity> {
    const at = this.#position ? undefined : this.#location && (riderLocation(this.#entity, this.id) ?? this.#location);
    const position: Position | undefined = this.#position ?? (at && [at.x, at.y, at.z]);
    return {
      id: this.id, dimension: this.dimension,
      ...(this.#type !== undefined && {type: this.#type}), ...(this.#tags && {tags: this.#tags}), ...(position && {position}),
      ...(this.#rotation && {rotation: this.#rotation}), ...(this.#eyeHeight !== undefined && {eyeHeight: this.#eyeHeight}),
      ...(this.#boundingBox && {boundingBox: this.#boundingBox}), ...(this.#player && {name: this.#player.name, gamemode: this.#player.gamemode}),
    };
  }
  /** Prototype getters are not own properties; serialize every attribute for diagnostics and comparisons. */
  toJSON() {
    const {id, type, tags, position, boundingBox, rotation, dimension, eyeHeight, name, gamemode} = this;
    return {id, type, tags, position, boundingBox, rotation, dimension, eyeHeight, name, gamemode};
  }
}

export function runtimeEntity(entity: Entity, dimension: string, location?: Vector3, id?: string, known?: KnownEntity): RuntimeEntity {
  return new LazyEntity(entity, dimension, location, id, known);
}

/** The attributes that `entity` keeps, and how to read the same ones from another object. */
export function keptAttributes(entity: RuntimeEntity): {kept: Partial<RuntimeEntity>; of: (again: RuntimeEntity | undefined) => Partial<RuntimeEntity> | undefined} {
  const kept = entity instanceof LazyEntity ? entity.kept() : {id: entity.id};
  return {kept, of: again => again && Object.fromEntries(Object.keys(kept).map(key => [key, again[key as keyof RuntimeEntity]]))};
}
