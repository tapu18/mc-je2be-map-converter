import { world, type Entity, type Vector3 } from "@minecraft/server";
import { isDisplayType, javaEntityType } from "@je2be/core/host";

// The mob that rides a display (#1426, docs/findings/04-Script-API/1426-display-passenger.md).

/** Marks a rider, so that it is found again after a restart. */
const riderProperty = "je2be:display_rider";
const riders = new Set<string>();

/** Where Bedrock seats these mobs from the seat, which is at the feet of the display. Others sit on it exactly. */
const lifts = new Map<string, number>([
  ...`bogged drowned evoker husk parched piglin piglin_brute pillager skeleton stray vindicator wither_skeleton zombie zombie_villager zombified_piglin`
    .split(" ").map(id => [`minecraft:${id}`, -0.5] as const),
  ["minecraft:endermite", 0.2],
]);

export function mountDisplay(vehicle: Entity, rider: Entity): void {
  if (!vehicle.getComponent("minecraft:rideable")?.addRider(rider)) throw Error(`Passengers: Bedrock did not seat ${rider.typeId}`);
  rider.setDynamicProperty(riderProperty, true);
  riders.add(rider.id);
}

/** What an entity rides. Bedrock leaves the rider on a display that was killed until the next tick, Java does not. */
export function vehicleOf(entity: Entity): Entity | undefined {
  const vehicle = entity.getComponent("minecraft:riding")?.entityRidingOn;
  if (!vehicle?.isValid) return;
  return isDisplayType(vehicle.typeId) && vehicle.getComponent("minecraft:health")?.currentValue === 0 ? undefined : vehicle;
}

/**
 * Java moves a passenger at once with its vehicle, Bedrock in the next tick. The position of a rider is that of its
 * display. Undefined for everything else, which costs a set lookup for the entities a selector lists.
 */
export function riderLocation(entity: Entity, id: string): Vector3 | undefined {
  if (!riders.size || !riders.has(id)) return;
  const vehicle = vehicleOf(entity);
  if (!vehicle || !isDisplayType(vehicle.typeId)) return;
  const {x, y, z} = vehicle.location;
  return {x, y: y + (lifts.get(javaEntityType(entity.typeId)) ?? 0), z};
}

export function trackPassengers(): void {
  const note = (entity: Entity) => { if (entity.isValid && entity.getDynamicProperty(riderProperty) === true) riders.add(entity.id); };
  const noteLoaded = () => { for (const id of ["overworld", "nether", "the_end"]) world.getDimension(id).getEntities().forEach(note); };
  world.afterEvents.entityLoad.subscribe(({entity}) => note(entity));
  world.afterEvents.worldLoad.subscribe(noteLoaded);
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { riders.delete(removedEntityId); });
}
