import { fallDistance, sleepTimer } from "./entity-motion-nbt.ts";
import { DecodedNbt } from "./decoded-nbt.ts";
import { readDisplay, writeDisplay } from "./display.ts";
import { mannequinPoseProperty, mannequinType, legacyFallDistance, isDisplayField, isDisplayType, noAiRejection, deserializeStorage, serializeStorage, nbt, type EntityField, type EntityFieldUpdate, type NbtTag, type NbtCompound, type EntityTransform, type Position, type RuntimeState } from "@je2be/core/host";
import { applyStateFields, isStateField, readStateField, type FieldRead } from "./entity-state.ts";
import { golemWeather, isCopperGolem, writeGolemWeather } from "./copper-golem.ts";
import { canStop, isStopped, readNoAi, writeNoAi } from "./no-ai.ts";
import { readInteraction, writeInteractionFields } from "./interaction.ts";
import { canFloat, floats, liftedImpulse, setFloating, verticalMotion } from "./lift.ts";
import { frameRotation, settleFrame } from "./frames.ts";
import { forgetOnGround, keepOnGround, onGround } from "./on-ground.ts";
import { readPaintingField, settlePainting, writePaintingVariant } from "./paintings.ts";
import { system, world, type Entity } from "@minecraft/server";

export const javaUuidProperty = "je2be:java_uuid";
const standPitchProperty = "je2be:armor_stand_pitch";
/** BE keeps no pitch on the display actors; Java Rotation[1] is held here (#640). */
export const displayPitchProperty = "je2be:display_pitch";
const mannequinPitchProperty = "je2be:mannequin_pitch";
const trackedStands = new Map<string, number>();
type FireAdjustment = {kind: "rounded"; excess: number; last: number} | {kind: "signed"; ticks: number; tick: number};
const fireAdjustments = new Map<string, FireAdjustment>();
const pendingMotion = new Map<string, {tick: number; motion: Position}>();
const vector = ([x, y, z]: Position) => ({x, y, z});

export function javaUuid(entity: Entity): [number, number, number, number] | undefined {
  const value = entity.getDynamicProperty(javaUuidProperty);
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return;
  const hex = value.replaceAll("-", "");
  return [0, 8, 16, 24].map(offset => parseInt(hex.slice(offset, offset + 8), 16) | 0) as [number, number, number, number];
}

function trackStand(entity: Entity) {
  if (entity.typeId !== "minecraft:armor_stand") return;
  const pitch = entity.getDynamicProperty(standPitchProperty);
  if (typeof pitch === "number" && pitch !== 0) trackedStands.set(entity.id, pitch);
}

export function trackEntityNbt() {
  world.afterEvents.entityLoad.subscribe(({entity}) => trackStand(entity));
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => {
    trackedStands.delete(removedEntityId);
    pendingMotion.delete(removedEntityId);
    fireAdjustments.delete(removedEntityId);
    forgetOnGround(removedEntityId);
  });
  system.runInterval(() => {
    for (const [id, {tick}] of pendingMotion) if (tick !== system.currentTick) pendingMotion.delete(id);
    for (const id of fireAdjustments.keys()) {
      const entity = world.getEntity(id);
      if (entity?.isValid) remainingFire(entity, true);
      else fireAdjustments.delete(id);
    }
    for (const [id, pitch] of trackedStands) {
      const entity = world.getEntity(id);
      if (!entity?.isValid) { trackedStands.delete(id); continue; }
      const rotation = entity.getRotation();
      if (rotation.x !== pitch) entity.setRotation({x: pitch, y: rotation.y});
    }
  }, 1);
}

/**
 * BDS does not keep an armor stand's pitch as set (a restored stand with Rotation pitch -30.25 read back -20.25, #584).
 * Hold the Java pitch in a dynamic property and restore it every tick.
 */
export function holdStandPitch(entity: Entity, pitch: number): void {
  if (entity.typeId !== "minecraft:armor_stand") return;
  entity.setDynamicProperty(standPitchProperty, pitch || undefined);
  if (pitch) trackedStands.set(entity.id, pitch);
  else trackedStands.delete(entity.id);
}

export function entityRotation(entity: Entity) {
  const hung = frameRotation(entity);
  if (hung) return hung;
  const {x, y} = entity.getRotation();
  if (isDisplayType(entity.typeId) || entity.typeId === mannequinType) {
    const pitch = entity.getDynamicProperty(entity.typeId === mannequinType ? mannequinPitchProperty : displayPitchProperty);
    return {x: typeof pitch === "number" ? pitch : 0, y};
  }
  return {x: trackedStands.get(entity.id) ?? x, y};
}

export function entityMotion(entity: Entity): Position {
  const pending = pendingMotion.get(entity.id);
  if (pending?.tick === system.currentTick) return pending.motion;
  const {x, y, z} = entity.getVelocity();
  return [x, verticalMotion(entity, y), z];
}

export function applyTransform(entity: Entity, transform: EntityTransform): void {
  const {position, rotation, motion} = transform;
  const angles = rotation && {x: rotation[1], y: rotation[0]};
  if (position) keepOnGround(entity, () => {
    if (!entity.tryTeleport(vector(position), {keepVelocity: true, ...(angles && {rotation: angles})})) throw Error("entity teleport failed");
  });
  if (angles) {
    // Turn a player as `tp` does. BDS rejects keepVelocity for players (#948).
    if (!position && entity.typeId === "minecraft:player") {
      if (!entity.tryTeleport(entity.location, {rotation: angles})) throw Error("player rotation failed");
    } else if (!position) entity.setRotation(angles);
    if (isDisplayType(entity.typeId)) entity.setDynamicProperty(displayPitchProperty, angles.x || undefined);
    if (entity.typeId === mannequinType) {
      entity.setDynamicProperty(mannequinPitchProperty, angles.x || undefined);
      entity.setProperty("je2be:head_pitch", Math.max(-90, Math.min(90, angles.x)));
    }
    holdStandPitch(entity, angles.x);
  }
  if (position) { settlePainting(entity); settleFrame(entity); }
  if (motion) {
    entity.clearVelocity();
    entity.applyImpulse(liftedImpulse(entity, motion));
    // BDS applies the impulse in physics. Java can already read the latest write in the same command chain.
    pendingMotion.set(entity.id, {tick: system.currentTick, motion});
  }
}

const nameProperty = "je2be:entity_custom_name";
const invisibleProperty = "je2be:armor_stand_invisible";
const invisibilityEffect = "minecraft:invisibility";
const armorStandInvisibilityReason = "unsupported entity NBT: Invisible is implemented for armor stands only";

export function applyArmorStandInvisibility(entity: Entity, invisible: boolean): void {
  if (entity.typeId !== "minecraft:armor_stand") throw Error(armorStandInvisibilityReason);
  const before = entity.getDynamicProperty(invisibleProperty) === true;
  if (before === invisible) return;
  if (invisible) {
    if (entity.getEffect(invisibilityEffect)) throw Error("Invisible: armor stand already has a separate invisibility effect");
    const result = entity.runCommand("effect @s invisibility infinite 0 true");
    if (!result.successCount) throw Error("Invisible: Bedrock rejected invisibility");
  } else entity.removeEffect(invisibilityEffect);
  entity.setDynamicProperty(invisibleProperty, invisible || undefined);
}

/** The stand's invisibility effect stands for Java's `Invisible` flag, not for an effect. */
export const hasVirtualInvisibility = (entity: Entity): boolean => entity.getDynamicProperty(invisibleProperty) === true;

// The generated pack overrides minecraft:armor_stand with these events (pack/entities/armor_stand.json, #513).
const noGravityProperty = "je2be:armor_stand_no_gravity";
const armorStandGravityReason = "unsupported entity NBT: NoGravity is implemented for armor stands, dropped items, tridents and shulker bullets only";

export function applyNoGravity(entity: Entity, noGravity: boolean): void {
  if (!canFloat(entity)) return applyArmorStandGravity(entity, noGravity);
  if (floats(entity) === noGravity) return;
  const motion = entityMotion(entity);
  setFloating(entity, noGravity);
  applyTransform(entity, {motion});
}

export function applyArmorStandGravity(entity: Entity, noGravity: boolean): void {
  if (entity.typeId !== "minecraft:armor_stand") throw Error(armorStandGravityReason);
  if ((entity.getDynamicProperty(noGravityProperty) === true) === noGravity) return;
  entity.triggerEvent(noGravity ? "je2be:no_gravity_add" : "je2be:no_gravity_remove");
  // Java stops a falling stand when NoGravity is set; Bedrock otherwise keeps its velocity.
  if (noGravity) entity.clearVelocity();
  entity.setDynamicProperty(noGravityProperty, noGravity || undefined);
}


export function setEntityName(entity: Entity, display: string, stored?: string): void {
  entity.nameTag = display;
  entity.setDynamicProperty(nameProperty, stored);
}

export function readEntityField(entity: Entity, key: EntityField): FieldRead {
  if (isStateField(key)) return readStateField(entity, key);
  if (isDisplayType(entity.typeId) && (isDisplayField(key) || key === "width" || key === "height")) {
    const value = readDisplay(entity).value.get(key);
    return value ? {value} : {};
  }
  if (isDisplayField(key)) return {};
  switch (key) {
    case "pose": {
      const pose = entity.typeId === mannequinType ? entity.getProperty(mannequinPoseProperty) : undefined;
      return typeof pose === "string" ? {value: nbt.string(pose)} : {};
    }
    case "variant": case "facing": return readPaintingField(entity, key);
    case "interaction": case "attack": case "width": case "height": case "response": {
      const value = entity.typeId === "je2be:interaction" ? readInteraction(entity).value.get(key) : undefined;
      return value ? {value} : {};
    }
    case "data": {
      if (entity.typeId === "je2be:marker") return {value: readCustomData(entity)};
      if (entity.typeId === "je2be:interaction") {
        const value = readCustomData(entity);
        return value.value.size ? {value} : {};
      }
      return {error: customDataUnavailable};
    }
    case "CustomName": {
      const display = entity.nameTag;
      const stored = entity.getDynamicProperty(nameProperty);
      if (typeof stored === "string") {
        const saved = deserializeStorage(stored).value;
        const previousDisplay = saved.get("display");
        const value = saved.get("name");
        if (value && previousDisplay?.type === "string" && previousDisplay.value === display) return {value};
      }
      return display ? {value: nbt.string(display)} : {};
    }
    case "Tags": {
      const tags = entity.getTags();
      return tags.length ? {value: nbt.list("string", tags.map(nbt.string))} : {};
    }
    case "Invisible": return entity.typeId === "minecraft:armor_stand"
      ? {value: nbt.byte(entity.getDynamicProperty(invisibleProperty) === true ? 1 : 0)}
      : {error: armorStandInvisibilityReason};
    case "NoGravity":
      if (canFloat(entity)) return floats(entity) ? {value: nbt.byte(1)} : {};
      if (entity.typeId !== "minecraft:armor_stand") return {error: armorStandGravityReason};
      return entity.getDynamicProperty(noGravityProperty) === true ? {value: nbt.byte(1)} : {};
    case "NoAI": return canStop(entity) ? readNoAi(entity) : {error: `unsupported entity NBT: ${noAiRejection}`};
    case "weather_state": return isCopperGolem(entity) ? {value: nbt.string(golemWeather(entity))} : {};
    case "Fire": return {value: nbt.short(remainingFire(entity))};
    case "OnGround": return {value: nbt.byte(onGround(entity) ? 1 : 0)};
    case "fall_distance": return {value: nbt.double(fallDistance(entity))};
    // Java 1.21.5 and later have no FallDistance; sources through 1.21.4 read the float through the legacy field (#1084).
    case "FallDistance": return {};
    case legacyFallDistance: return {value: nbt.float(Math.fround(fallDistance(entity)))};
    case "SleepTimer": return entity.typeId === "minecraft:player" ? {value: nbt.short(sleepTimer(entity))} : {};
  }
}

function setTags(entity: Entity, tags: readonly string[]) {
  const before = new Set(entity.getTags());
  const after = new Set(tags);
  for (const tag of before) {
    if (!after.has(tag) && !entity.removeTag(tag)) throw Error(`Tags: Bedrock did not remove ${tag}`);
  }
  for (const tag of after) {
    if (!before.has(tag) && !entity.addTag(tag)) throw Error(`Tags: Bedrock rejected ${tag}`);
  }
}

function nativeFire(entity: Entity): number {
  return Math.max(0, entity.getComponent("minecraft:onfire")?.onFireTicksRemaining ?? 0);
}

function remainingFire(entity: Entity, writable = false): number {
  const native = nativeFire(entity);
  const adjustment = fireAdjustments.get(entity.id);
  if (!adjustment) return Math.min(native, 32767);
  if (adjustment.kind === "signed") {
    // Java saves the signed value immediately and normalizes it on the next entity tick.
    if (!native && adjustment.tick === system.currentTick) return adjustment.ticks;
    fireAdjustments.delete(entity.id);
    return Math.min(native, 32767);
  }
  if (!native || native > adjustment.last) {
    // Rain, water, and native ignition can change the real fire state independently.
    fireAdjustments.delete(entity.id);
    return Math.min(native, 32767);
  }
  adjustment.last = native;
  if (writable && native <= adjustment.excess) {
    entity.extinguishFire(false);
    fireAdjustments.delete(entity.id);
  }
  return Math.max(0, native - adjustment.excess);
}

function setFire(entity: Entity, ticks: number): void {
  if (ticks <= 0) {
    entity.extinguishFire(false);
    if (ticks < 0) fireAdjustments.set(entity.id, {kind: "signed", ticks, tick: system.currentTick});
    else fireAdjustments.delete(entity.id);
    return;
  }
  const seconds = Math.ceil(ticks / 20);
  const previous = nativeFire(entity);
  // BDS truncates fractional seconds and extends existing fire without shortening it.
  const shorten = previous > seconds * 20;
  if (shorten) entity.extinguishFire(false);
  if (!entity.setOnFire(seconds, false)) {
    if (shorten) entity.setOnFire(Math.ceil(previous / 20), false);
    throw Error("Fire: Bedrock rejected ignition");
  }
  const native = nativeFire(entity);
  const excess = native - ticks;
  if (excess > 0) fireAdjustments.set(entity.id, {kind: "rounded", excess, last: native});
  else fireAdjustments.delete(entity.id);
}

/** `to` replaces `from`. */
export function copyFire(from: Entity, to: Entity): void {
  const ticks = remainingFire(from);
  if (ticks) setFire(to, ticks);
}

export function applyEntityFields(entity: Entity, update: EntityFieldUpdate, scores: RuntimeState["scores"]): void {
  const {tags, name, fire, invisible, noGravity, noAi, weatherState, data, display, interactionFields} = update;
  if (data && entity.typeId !== "je2be:marker" && entity.typeId !== "je2be:interaction") throw Error(customDataUnavailable);
  if (interactionFields && entity.typeId !== "je2be:interaction") throw Error("interaction fields are available for interaction entities only");
  const beforeDisplay = display && readDisplay(entity);
  const beforeInteraction = interactionFields && readInteraction(entity);
  const beforeData = data && readCustomData(entity);
  const beforeInvisible = invisible === undefined ? undefined : entity.getDynamicProperty(invisibleProperty) === true;
  const beforeNoGravity = noGravity === undefined ? undefined : canFloat(entity) ? floats(entity) : entity.getDynamicProperty(noGravityProperty) === true;
  const beforeNoAi = noAi === undefined ? undefined : isStopped(entity);
  const beforeWeather = weatherState && golemWeather(entity);
  const beforeTags = tags && entity.getTags();
  const beforeName = name && entity.nameTag;
  const beforeProperty = name && entity.getDynamicProperty(nameProperty);
  const property = name?.component && serializeStorage(nbt.compound({name: name.component, display: nbt.string(name.display)}));
  try {
    if (display) writeDisplay(entity, display);
    if (interactionFields) writeInteractionFields(entity, interactionFields);
    if (data) writeCustomData(entity, data);
    if (tags) setTags(entity, tags);
    if (name) setEntityName(entity, name.display, property);
    if (invisible !== undefined) applyArmorStandInvisibility(entity, invisible);
    if (noGravity !== undefined) applyNoGravity(entity, noGravity);
    if (noAi !== undefined) writeNoAi(entity, noAi);
    if (weatherState) writeGolemWeather(entity, weatherState);
    applyStateFields(entity, update);
    if (fire !== undefined) setFire(entity, fire);
    // Last: the painting is replaced by a new one, which takes the fields written above.
    if (update.variant !== undefined) writePaintingVariant(entity, update.variant, scores);
  } catch (error) {
    if (beforeDisplay) writeDisplay(entity, beforeDisplay);
    if (beforeInteraction) writeInteractionFields(entity, {interaction: null, attack: null, ...Object.fromEntries(beforeInteraction.value)});
    if (beforeData) writeCustomData(entity, beforeData);
    if (beforeInvisible !== undefined) applyArmorStandInvisibility(entity, beforeInvisible);
    if (beforeNoGravity !== undefined) applyNoGravity(entity, beforeNoGravity);
    if (beforeNoAi !== undefined) writeNoAi(entity, beforeNoAi);
    if (beforeWeather) writeGolemWeather(entity, beforeWeather);
    if (beforeTags) setTags(entity, beforeTags);
    if (beforeName !== undefined) {
      entity.nameTag = beforeName;
      entity.setDynamicProperty(nameProperty, beforeProperty);
    }
    throw error;
  }
}

const customDataUnavailable = "data is available for marker and interaction entities only";

// Keep the existing marker keys so worlds saved before interaction data support still load.
const customDataPrefix = (entity: Entity) => entity.typeId === "je2be:marker" ? "je2be:marker" : "je2be:interaction_data";
const decodedData = new DecodedNbt();
/** Callers must not change the returned value. The commit alone repeats after two writes, so the kept value goes by the whole text. */
function readCustomData(entity: Entity): NbtCompound {
  const prefix = customDataPrefix(entity);
  const commit = entity.getDynamicProperty(`${prefix}_nbt`);
  if (typeof commit !== "string") return nbt.compound({});
  const {version, generation, chunks} = JSON.parse(commit);
  if (version !== 1 || (generation !== 0 && generation !== 1) || !Number.isSafeInteger(chunks) || chunks < 1) throw Error("invalid entity data commit");
  let encoded = "";
  for (let i = 0; i < chunks; i++) {
    const chunk = entity.getDynamicProperty(`${prefix}:${generation}:${i}`);
    if (typeof chunk !== "string") throw Error("missing entity data chunk");
    encoded += chunk;
  }
  const data = decodedData.read(entity.id, encoded).value.get("data");
  if (data?.type !== "compound") throw Error("invalid entity data");
  return data;
}
export function writeCustomData(entity: Entity, data: NbtCompound): void {
  const prefix = customDataPrefix(entity);
  const commitKey = `${prefix}_nbt`;
  const previous = entity.getDynamicProperty(commitKey);
  const old = typeof previous === "string" ? JSON.parse(previous) : undefined;
  const generation = old?.generation === 1 ? 0 : 1;
  const encoded = serializeStorage(nbt.compound({data}));
  // At most 4 UTF-8 bytes per code point; avoid splitting surrogate pairs.
  const points = Array.from(encoded);
  const chunks = [];
  for (let i = 0; i < points.length; i += 7000) chunks.push(points.slice(i, i + 7000).join(""));
  chunks.forEach((chunk, i) => entity.setDynamicProperty(`${prefix}:${generation}:${i}`, chunk));
  entity.setDynamicProperty(commitKey, JSON.stringify({version: 1, generation, chunks: chunks.length}));
  if (old) for (let i = 0; i < old.chunks; i++) entity.setDynamicProperty(`${prefix}:${old.generation}:${i}`, undefined);
}
