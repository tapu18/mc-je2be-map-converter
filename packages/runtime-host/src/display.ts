import { TextPrimitive, system, world, type Entity } from "@minecraft/server";
import { displayModel, displayModelProperty, deserializeStorage, serializeStorage, prepareDisplay, isDisplayType, toRawText, entityUuid, type TextFormat, type NbtCompound, type NbtTag } from "@je2be/core/host";
import { displayPitchProperty, entityRotation, javaUuidProperty } from "./entity-nbt.ts";

let modelIds = new Map<string, number>();
const property = "je2be:display_nbt";
const shapes = new Map<string, TextPrimitive>();
export function readDisplay(entity: Entity): NbtCompound {
  const encoded = entity.getDynamicProperty(property);
  if (typeof encoded !== "string") throw Error("display NBT is not initialized");
  return deserializeStorage(encoded);
}
function projectText(entity: Entity) {
  if (entity.typeId !== "je2be:text_display" || shapes.has(entity.id)) return;
  const value = readDisplay(entity).value;
  const number = (tag?: NbtTag) => typeof tag?.value === "number" ? tag.value : 0;
  const text = toRawText(value.get("text")!, {selector: () => ({ok:false, message:"dynamic display text is unsupported"})});
  const transform = value.get("transformation") as NbtCompound;
  const translation = transform.value.get("translation")!;
  const xyz = translation.type === "list" ? translation.value.map(number) : [0,0,0];
  const shape = new TextPrimitive({x:xyz[0]!, y:xyz[1]!, z:xyz[2]!}, text.rawtext);
  shape.attachedTo = entity;
  const background = number(value.get("background")) >>> 0;
  if (!number(value.get("default_background"))) shape.backgroundColorOverride = {red:((background >>> 16) & 255)/255, green:((background >>> 8) & 255)/255, blue:(background & 255)/255, alpha:(background >>> 24)/255};
  shape.depthTest = !number(value.get("see_through"));
  shape.maximumRenderDistance = Math.max(0, number(value.get("view_range")) * 64);
  shape.useRotation = value.get("billboard")?.value !== "center";
  const rotation = entityRotation(entity);
  shape.rotation = {x:rotation.x, y:rotation.y, z:0};
  const scale = transform.value.get("scale");
  // Nonuniform scales and quaternion rotations are held, with a conversion diagnostic.
  if (scale?.type === "list") shape.scale = Math.max(-1000, Math.min(1000, number(scale.value[0])));
  world.primitiveShapesManager.addText(shape, entity.dimension);
  shapes.set(entity.id, shape);
}

export const randomUuid = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,c => {const r = Math.floor(Math.random()*16); return (c === "x" ? r : (r & 3) | 8).toString(16);});

export function spawnDisplay(dimension: string, position: {x:number; y:number; z:number}, type: string, initial: NbtCompound, textFormat?: TextFormat, uuid?: string): Entity {
  if (!isDisplayType(type)) throw Error("invalid display type");
  const normalized = prepareDisplay(type, initial, textFormat);
  const encoded = serializeStorage(normalized);
  const bytes = Array.from(encoded).reduce((n,c) => n + (c.codePointAt(0)! > 0xffff ? 4 : c.charCodeAt(0) > 0x7ff ? 3 : c.charCodeAt(0) > 0x7f ? 2 : 1), 0);
  if (bytes > 32767) throw Error("display NBT exceeds dynamic property capacity");
  uuid ??= entityUuid(initial) ?? randomUuid();
  for (const dim of ["overworld","nether","the_end"]) if (world.getDimension(dim).getEntities().some(e => e.getDynamicProperty(javaUuidProperty) === uuid)) throw Error("an entity with this Java UUID already exists");
  const pos = initial.value.get("Pos");
  if (pos?.type === "list" && pos.value.length === 3 && pos.value.every(t => typeof t.value === "number" && Number.isFinite(t.value))) position = {x:Number(pos.value[0]!.value), y:Number(pos.value[1]!.value), z:Number(pos.value[2]!.value)};
  const tags = initial.value.get("Tags");
  const rotation = initial.value.get("Rotation");
  return placeDisplay(dimension, position, type.replace("minecraft:","je2be:"), encoded, uuid,
    tags?.type === "list" ? tags.value.map(tag => tag.type === "string" ? tag.value : "") : [],
    rotation?.type === "list" && rotation.value.length === 2 ? {x:Number(rotation.value[1]!.value),y:Number(rotation.value[0]!.value)} : undefined);
}

/**
 * Spawn an already normalized display. Shared by summon and the restore of saved displays (#640), which
 * checks Java UUID uniqueness itself: the converter rejects duplicates, so it scans no other entities.
 */
export function placeDisplay(dimension: string, position: {x:number; y:number; z:number}, typeId: string, encoded: string, uuid: string, tags: readonly string[], rotation?: {x:number; y:number}): Entity {
  const entity = world.getDimension(dimension).spawnEntity(typeId, position);
  try {
    entity.setDynamicProperty(javaUuidProperty, uuid);
    entity.setDynamicProperty(property, encoded);
    for (const tag of tags) {
      if (!tag.length || tag.length >= 256 || (!entity.addTag(tag) && !entity.hasTag(tag))) throw Error("display tag was rejected");
    }
    if (rotation) {
      entity.setRotation(rotation);
      if (rotation.x) entity.setDynamicProperty(displayPitchProperty, rotation.x);
    }
    if (modelIds.size && typeId !== "je2be:text_display") {
      const {model} = displayModel(typeId, deserializeStorage(encoded));
      const id = model && modelIds.get(`${typeId.slice("je2be:".length)}:${JSON.stringify(model)}`);
      if (id !== undefined) entity.setProperty(displayModelProperty, id);
    }
    entity.setDynamicProperty(entity.typeId + "_ready", true);
  } catch (error) {entity.remove(); throw error;}
  try {projectText(entity);} catch (error) {console.warn("[je2be] display projection failed: " + error);}
  return entity;
}

/** Primitives do not survive a restart. Rebuild for loaded actors and release on unload/removal. */
export function trackDisplays(models?: [string, number][]): void {
  modelIds = new Map(models);
  world.afterEvents.entityLoad.subscribe(({entity}) => {if (entity.typeId === "je2be:text_display") system.run(() => {try {projectText(entity);} catch (error) {console.warn("[je2be] display projection failed: " + error);}});});
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => {shapes.get(removedEntityId)?.remove(); shapes.delete(removedEntityId);});
  system.runInterval(() => {
    for (const [id, shape] of shapes) {
      const entity = world.getEntity(id);
      if (!entity?.isValid) {shape.remove(); shapes.delete(id); continue;}
      if (shape.useRotation) {const r = entityRotation(entity); shape.rotation = {x:r.x,y:r.y,z:0};}
    }
  }, 1);
}
