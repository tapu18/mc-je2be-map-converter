import { world, type Entity, type Player } from "@minecraft/server";
import type { CloudState } from "@je2be/core/host";
import { attempt } from "./host-result.ts";
import { savedProperty, saveLeaving } from "./leaving.ts";

// Summoned area effect clouds (#964). Bedrock ends its own clouds by data that scripts cannot write, so the structure file has
// one that stays, and the runtime counts its age, gives the effects and removes it as Java does (poc/summon-types).

const property = "je2be:cloud";
/** Bedrock's longest effect stands for Java's infinite duration. */
const infinite = 20_000_000;
/** A crash loses at most this much of the age. */
const saveInterval = 200;
/** `victims` maps an entity to the age at which the cloud can affect it again. */
interface Cloud extends CloudState { victims: Map<string, number> }
const clouds = new Map<string, Cloud>();

const encoded = ({victims, ...state}: Cloud) => JSON.stringify({...state, victims: [...victims]});
function save(entity: Entity, cloud: Cloud): void { entity.setDynamicProperty(property, encoded(cloud)); }
export function startCloud(entity: Entity, state: CloudState): void {
  const cloud = {...state, victims: new Map<string, number>()};
  save(entity, cloud);
  clouds.set(entity.id, cloud);
}
function restore(entity: Entity): void {
  const saved = entity.typeId === "minecraft:area_effect_cloud" && !clouds.has(entity.id) ? savedProperty(entity, property) : undefined;
  if (saved === undefined) return;
  const {victims, ...state} = JSON.parse(saved) as CloudState & {victims: [string, number][]};
  clouds.set(entity.id, {...state, victims: new Map(victims)});
}

/** Java's living entities that potions affect. Armor stands and the pack's own types are not. */
const affected = (entity: Entity) => entity.isValid && entity.typeId !== "minecraft:armor_stand" && !entity.typeId.startsWith("je2be:")
  && (entity.getComponent("minecraft:health")?.currentValue ?? 0) > 0
  && !(entity.typeId === "minecraft:player" && String((entity as Player).getGameMode()).toLowerCase() === "spectator");

function affect(entity: Entity, cloud: Cloud): boolean {
  const {x, y, z} = entity.location, {victims} = cloud;
  for (const [id, until] of victims) if (cloud.age >= until) victims.delete(id);
  // The search is by distance from the feet, which can be far below a tall mob's top.
  for (const victim of entity.dimension.getEntities({location: {x, y, z}, maxDistance: cloud.radius + 16})) {
    if (victims.has(victim.id) || !affected(victim)) continue;
    const at = victim.location, {center, extent} = victim.getAABB();
    if ((at.x - x) ** 2 + (at.z - z) ** 2 > cloud.radius ** 2 || center.y - extent.y >= y + 0.5 || center.y + extent.y <= y) continue;
    victims.set(victim.id, cloud.age + cloud.reapply);
    for (const {type, amplifier, duration, showParticles} of cloud.effects) if (duration) victim.addEffect(type, duration < 0 ? infinite : duration, {amplifier, showParticles});
    if (cloud.radiusOnUse) {
      cloud.radius += cloud.radiusOnUse;
      if (cloud.radius < 0.5) return false;
    }
    if (cloud.durationOnUse && cloud.duration !== -1) {
      cloud.duration += cloud.durationOnUse;
      if (cloud.duration <= 0) return false;
    }
  }
  return true;
}

/** One Java tick of a cloud. False when it ends. */
function advance(entity: Entity, cloud: Cloud): boolean {
  cloud.age++;
  if (cloud.duration !== -1 && cloud.age - cloud.wait >= cloud.duration) return false;
  if (cloud.age < cloud.wait) return true;
  if (cloud.radiusPerTick) {
    cloud.radius += cloud.radiusPerTick;
    if (cloud.radius < 0.5) return false;
  }
  return cloud.age % 5 !== 0 || !cloud.effects.length || affect(entity, cloud);
}

/** Runs after the functions of a tick, where Java ticks entities. */
export function tickClouds(): void {
  for (const [id, cloud] of [...clouds]) {
    const result = attempt(() => {
      const entity = world.getEntity(id);
      // Java stops the age of an entity that is not loaded.
      if (!entity?.isValid) return;
      if (!advance(entity, cloud)) { clouds.delete(id); entity.remove(); }
      else if (cloud.age % saveInterval === 0) save(entity, cloud);
    });
    if (result.ok) continue;
    console.warn(`[je2be] area effect cloud: ${result.error.message}`);
    clouds.delete(id);
  }
}

export function trackClouds(): void {
  world.afterEvents.entityLoad.subscribe(({entity}) => { if (entity.isValid) restore(entity); });
  world.beforeEvents.entityRemove.subscribe(({removedEntity}) => {
    const cloud = clouds.get(removedEntity.id);
    if (cloud) saveLeaving(removedEntity, property, encoded(cloud));
  });
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { clouds.delete(removedEntityId); });
}
