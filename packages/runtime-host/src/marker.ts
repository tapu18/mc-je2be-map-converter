import { world, type Entity } from "@minecraft/server";
import { nbt, savedOnGround, type EntityInitialState, type NbtCompound } from "@je2be/core/host";
import { javaUuidProperty, setEntityName, writeCustomData } from "./entity-nbt.ts";
import { summonUuid } from "./java-uuid.ts";
import { holdOnGround } from "./on-ground.ts";

/** Summon a marker, whose Java UUID must be unused in every dimension. As in Java, `Pos` in the NBT does not move it (#1358). */
export function spawnMarker(dimension: string, position: {x: number; y: number; z: number}, initial: NbtCompound, uuid?: string, name?: EntityInitialState["name"]): Entity {
  return placeMarker(dimension, position, initial, summonUuid(initial, uuid), name);
}

/**
 * Publish only a fully initialized entity; a failed spawn leaves no selectable partial record. Shared by summon and the
 * restore of saved markers (#836), which checks Java UUID uniqueness itself: the converter rejects duplicates, so it
 * scans no other entities. The restore sets the name itself, to report a failure per field.
 */
export function placeMarker(dimension: string, position: {x: number; y: number; z: number}, initial: NbtCompound, uuid: string, name?: EntityInitialState["name"]): Entity {
  const tags = initial.value.get("Tags");
  const data = initial.value.get("data");
  const rotation = initial.value.get("Rotation");
  const entity = world.getDimension(dimension).spawnEntity("je2be:marker", position);
  try {
    entity.setDynamicProperty(javaUuidProperty, uuid);
    writeCustomData(entity, data?.type === "compound" ? data : nbt.compound({}));
    holdOnGround(entity, savedOnGround(initial));
    if (name) setEntityName(entity, name.display, name.stored);
    if (tags?.type === "list") for (const tag of tags.value) {
      if (tag.type === "string" && !entity.addTag(tag.value) && !entity.hasTag(tag.value)) throw Error("marker tag was rejected");
    }
    if (rotation?.type === "list" && rotation.value.length === 2) {
      const [yaw, pitch] = rotation.value.map(v => Number(v.value));
      if (Number.isFinite(yaw) && Number.isFinite(pitch)) entity.setRotation({x: pitch!, y: yaw!});
    }
    entity.setDynamicProperty("je2be:marker_ready", true);
    return entity;
  } catch (error) { entity.remove(); throw error; }
}
