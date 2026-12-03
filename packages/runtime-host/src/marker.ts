import { world, type Entity, type VanillaEntityIdentifier } from "@minecraft/server";
import { nbt, type NbtCompound } from "../../core/src/nbt/nbt.ts";
import { entityUuid } from "../../core/src/java/world.ts";
import { javaUuidProperty, writeMarkerData } from "./entity-nbt.ts";

/** Publish only a fully initialized entity; a failed spawn leaves no selectable partial record. */
export function spawnMarker(dimension: string, position: {x: number; y: number; z: number}, initial: NbtCompound, uuid?: string): Entity {
  const tags = initial.value.get("Tags");
  const data = initial.value.get("data");
  const rotation = initial.value.get("Rotation");
  const pos = initial.value.get("Pos");
  if (pos?.type === "list" && pos.value.length === 3 && pos.value.every(v => typeof v.value === "number" && Number.isFinite(v.value))) {
    position = {x: Number(pos.value[0]!.value), y: Number(pos.value[1]!.value), z: Number(pos.value[2]!.value)};
  }
  uuid ??= entityUuid(initial) ?? "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r & 3) | 8).toString(16);
  });
  for (const id of ["overworld", "nether", "the_end"]) {
    if (world.getDimension(id).getEntities().some(entity => entity.getDynamicProperty(javaUuidProperty) === uuid)) {
      throw Error("an entity with this Java UUID already exists");
    }
  }
  const entity = world.getDimension(dimension).spawnEntity("je2be:marker" as VanillaEntityIdentifier, position);
  try {
    entity.setDynamicProperty(javaUuidProperty, uuid);
    writeMarkerData(entity, data?.type === "compound" ? data : nbt.compound({}));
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
