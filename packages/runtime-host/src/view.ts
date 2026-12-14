import { isDisplayType } from "@je2be/core/host";
import type { Entity, Player, Vector3 } from "@minecraft/server";

// What a player looks at, for the looking_at condition of predicates (#914).

const REACH = 100;
/** Their Java entities have no size, so a view line never hits them. */
const sizeless = (type: string) => type === "je2be:marker" || isDisplayType(type);
const eyes = (entity: Entity): Vector3 => {
  if (entity.getComponent("minecraft:health") && !entity.typeId.startsWith("je2be:")) return entity.getHeadLocation();
  // Java puts the eyes of other entities at 85% of their height.
  const {center, extent} = entity.getAABB();
  return {x: entity.location.x, y: center.y - extent.y + extent.y * 2 * 0.85, z: entity.location.z};
};

/** Java takes the nearest entity on the view line, whatever it is, and then tests whether a block hides that entity's eyes. */
export function lookedAtEntity(player: Player): Entity | undefined {
  const from = player.getHeadLocation();
  const [hit] = player.dimension.getEntitiesFromRay(from, player.getViewDirection(), {maxDistance: REACH, ignoreBlockCollision: true})
    .filter(({entity}) => entity.id !== player.id && !sizeless(entity.typeId)
      && !(entity.typeId === "minecraft:player" && (entity as Player).getGameMode() === "Spectator"))
    .sort((a, b) => a.distance - b.distance);
  if (!hit) return;
  const to = eyes(hit.entity), direction = {x: to.x - from.x, y: to.y - from.y, z: to.z - from.z};
  const distance = Math.hypot(direction.x, direction.y, direction.z);
  const blocked = distance > 0 && player.dimension.getBlockFromRay(from, direction, {maxDistance: distance, includeLiquidBlocks: false, includePassableBlocks: false});
  return blocked ? undefined : hit.entity;
}
