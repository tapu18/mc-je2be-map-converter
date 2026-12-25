import { world, type Entity, type Player } from "@minecraft/server";
import { serializeStorage, entityUuid, savedOnGround, nbt, interactionSizeEvent, type NbtCompound, type EntityFieldUpdate } from "@je2be/core/host";
import { DecodedNbt } from "./decoded-nbt.ts";
import { javaUuid, javaUuidProperty, writeCustomData } from "./entity-nbt.ts";
import { holdOnGround } from "./on-ground.ts";

const property = "je2be:interaction_nbt";
const fields = ["width", "height", "response", "interaction", "attack"];
const freshUuid = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
  const r = Math.floor(Math.random() * 16);
  return (c === "x" ? r : (r & 3) | 8).toString(16);
});

const decoded = new DecodedNbt();
/** Callers must not change the returned value. */
export function readInteraction(entity: Entity): NbtCompound {
  const encoded = entity.getDynamicProperty(property);
  if (typeof encoded !== "string") throw Error("interaction NBT is not initialized");
  return decoded.read(entity.id, encoded);
}

export function writeInteractionFields(entity: Entity, update: NonNullable<EntityFieldUpdate["interactionFields"]>): void {
  const previous = readInteraction(entity);
  const next = nbt.compound(new Map(previous.value));
  for (const [key, value] of Object.entries(update)) {
    if (value) next.value.set(key, value);
    else next.value.delete(key);
  }
  const encoded = serializeStorage(next);
  // Dynamic strings have a UTF-8 byte limit. This state contains only the five interaction fields.
  if (Array.from(encoded).reduce((n, c) => n + (c.codePointAt(0)! > 0xffff ? 4 : c.charCodeAt(0) > 0x7ff ? 3 : c.charCodeAt(0) > 0x7f ? 2 : 1), 0) > 32767) throw Error("interaction NBT exceeds dynamic property capacity");
  const width = next.value.get("width"), height = next.value.get("height");
  if (width?.type !== "float" || height?.type !== "float" || !Number.isFinite(width.value) || !Number.isFinite(height.value) || width.value < 0 || height.value < 0) throw Error("invalid interaction dimensions");
  if (width.value !== previous.value.get("width")?.value || height.value !== previous.value.get("height")?.value) {
    // Missing generated events throw rather than silently keeping a different collision box.
    entity.triggerEvent(interactionSizeEvent(width.value, height.value));
  }
  entity.setDynamicProperty(property, encoded);
}

/** Summon an interaction, whose Java UUID must be unused in every dimension. */
export function spawnInteraction(dimension: string, position: {x: number; y: number; z: number}, initial: NbtCompound, uuid?: string): Entity {
  uuid ??= entityUuid(initial) ?? freshUuid();
  for (const id of ["overworld", "nether", "the_end"]) {
    if (world.getDimension(id).getEntities().some(e => e.getDynamicProperty(javaUuidProperty) === uuid)) throw Error("an entity with this Java UUID already exists");
  }
  return placeInteraction(dimension, position, initial, uuid);
}

/**
 * Publish only a fully initialized entity. Shared by summon and the restore of saved interactions (#836), which checks
 * Java UUID uniqueness itself, like `placeMarker`.
 */
export function placeInteraction(dimension: string, position: {x: number; y: number; z: number}, initial: NbtCompound, uuid: string): Entity {
  const entity = world.getDimension(dimension).spawnEntity("je2be:interaction", position);
  try {
    entity.setDynamicProperty(javaUuidProperty, uuid);
    const value = nbt.compound({width: nbt.float(1), height: nbt.float(1), response: nbt.byte(0)});
    entity.setDynamicProperty(property, serializeStorage(value));
    const update: NonNullable<EntityFieldUpdate["interactionFields"]> = {};
    for (const key of fields) {
      const tag = initial.value.get(key);
      if (!tag) continue;
      if (key === "width" || key === "height") {
        if (typeof tag.value !== "number") throw Error("interaction dimensions must be numeric");
        update[key] = nbt.float(Math.fround(tag.value));
      } else if (key === "response") update.response = nbt.byte(tag.value ? 1 : 0);
      else if ((key === "interaction" || key === "attack") && tag.type === "compound") update[key] = tag;
    }
    writeInteractionFields(entity, update);
    holdOnGround(entity, savedOnGround(initial));
    const data = initial.value.get("data");
    if (data?.type === "compound" && data.value.size) writeCustomData(entity, data);
    const tags = initial.value.get("Tags");
    if (tags?.type === "list") for (const tag of tags.value) {
      if (tag.type !== "string" || (!entity.addTag(tag.value) && !entity.hasTag(tag.value))) throw Error("interaction tag was rejected");
    }
    const rotation = initial.value.get("Rotation");
    if (rotation?.type === "list" && rotation.value.length === 2) entity.setRotation({x: Number(rotation.value[1]!.value), y: Number(rotation.value[0]!.value)});
    entity.setDynamicProperty("je2be:interaction_ready", true);
    return entity;
  } catch (error) { entity.remove(); throw error; }
}

/** The player of a recorded click, as Java finds it: only while that player is in the interaction's dimension (#1064). */
export function clickedPlayer(entity: Entity, field: "interaction" | "attack"): Player | undefined {
  const record = readInteraction(entity).value.get(field);
  const uuid = record?.type === "compound" ? record.value.get("player") : undefined;
  if (uuid?.type !== "intArray" || uuid.value.length !== 4) return;
  const dimension = entity.dimension.id;
  return world.getAllPlayers().find(player => player.dimension.id === dimension && javaUuid(player)?.every((part, index) => part === uuid.value[index]));
}

/** The caller supplies an attributed event. Commit before delivering advancement rewards. */
export function recordInteraction(target: Entity, player: Entity, field: "interaction" | "attack"): void {
  if (target.typeId !== "je2be:interaction" || player.typeId !== "minecraft:player") return;
  if (!javaUuid(player)) player.setDynamicProperty(javaUuidProperty, freshUuid());
  writeInteractionFields(target, {[field]: nbt.compound({player: {type: "intArray", value: Int32Array.from(javaUuid(player)!)}, timestamp: nbt.long(BigInt(world.getAbsoluteTime()))})});
}

export function registerInteractions(): void {
  // As in Java, only `kill` removes an interaction. Bedrock delivers it as `selfDestruct` damage (#1067).
  world.beforeEvents.entityHurt.subscribe(e => {
    if (e.hurtEntity.typeId === "je2be:interaction" && e.damageSource.cause !== "selfDestruct") e.cancel = true;
  });
  world.afterEvents.entityHitEntity.subscribe(e => {
    if (e.hitEntity.typeId !== "je2be:interaction") return;
    try { recordInteraction(e.hitEntity, e.damagingEntity, "attack"); }
    catch (error) { console.warn("[je2be] interaction event failed: " + error); }
  });
}
