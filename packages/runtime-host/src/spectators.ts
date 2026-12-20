import { GameMode, world, type Entity, type Player, type Vector2, type Vector3 } from "@minecraft/server";
import { entityRotation } from "./entity-nbt.ts";
import { isDying } from "./entity-state.ts";
import { attempt } from "./host-result.ts";
import { runtimeEntity } from "./runtime-entity.ts";

// Players who look through another entity (`spectate`, #1137). Like Java, the server forgets them when it stops.

/** The camera is sent when it moves, and this often while it stands still, for a client that loaded another dimension. */
const REFRESH_TICKS = 20;

/** Farther than a player flies in a tick. Command blocks that BE runs itself move players where `watchSpectators` cannot see. */
const MOVED_BLOCKS = 8;

type Place = { dimension: string; location: Vector3 };
/** `place` is where the player was last put. */
type Spectator = { target: string; place: Place; camera?: string; age: number };
const spectators = new Map<string, Spectator>();
let failed = false;

const sameVector = (a: Vector3, b: Vector3) => a.x === b.x && a.y === b.y && a.z === b.z;
const sameAngles = (a: Vector2, b: Vector2) => a.x === b.x && a.y === b.y;

/** The entity, unless it is gone or plays its death. */
function living(id: string): Entity | undefined {
  if (isDying(id)) return;
  const entity = world.getEntity(id);
  if (!entity?.isValid) return;
  const health = entity.getComponent("minecraft:health");
  return health && health.currentValue <= 0 ? undefined : entity;
}

/** The player, if still able to spectate. */
function spectating(id: string): Player | undefined {
  const player = living(id) as Player | undefined;
  return player?.getGameMode() === GameMode.Spectator ? player : undefined;
}

function release(id: string): void {
  if (!spectators.delete(id)) return;
  const player = world.getEntity(id) as Player | undefined;
  if (player?.isValid) player.camera.clear();
}

function moveTo(player: Player, target: Entity, rotation?: Vector2): Place {
  if (!player.tryTeleport(target.location, {dimension: target.dimension, ...(rotation && {rotation})})) throw Error("the player could not move to the target");
  return {dimension: target.dimension.id, location: target.location};
}

function movedAway({dimension, location: {x, y, z}}: Player, place: Place): boolean {
  return dimension.id !== place.dimension || Math.hypot(x - place.location.x, y - place.location.y, z - place.location.z) > MOVED_BLOCKS;
}

/** BE puts the head of some mobs in front of their body. Java looks from above the entity's position. */
function showCamera(player: Player, target: Entity, entry: Spectator): void {
  const {x, y, z} = target.location, rotation = entityRotation(target);
  const eyes = {x, y: y + runtimeEntity(target, target.dimension.id).eyeHeight, z};
  const camera = [target.dimension.id, x, eyes.y, z, rotation.x, rotation.y].join(" ");
  if (camera === entry.camera && ++entry.age < REFRESH_TICKS) return;
  player.camera.setCamera("minecraft:free", {location: eyes, rotation});
  entry.camera = camera;
  entry.age = 0;
}

/** Start looking through `targetId`, or stop without one. Java moves the player at once and turns them in their next tick. */
export function spectate(playerId: string, targetId: string | undefined): void {
  if (targetId === undefined) return release(playerId);
  if (spectators.get(playerId)?.target === targetId) return;
  const player = world.getEntity(playerId) as Player | undefined, target = world.getEntity(targetId);
  if (!player?.isValid || !target?.isValid) throw Error("entity is unavailable");
  const entry: Spectator = {target: targetId, place: moveTo(player, target), age: 0};
  showCamera(player, target, entry);
  spectators.set(playerId, entry);
}

/**
 * Call before a delegated command, and the result after it. Java stops spectating at once when a command moves the
 * player or changes their game mode. Input of the client is not processed in between, so any move is the command's.
 */
export function watchSpectators(): (() => void) | undefined {
  if (!spectators.size) return;
  const before = [...spectators.keys()].flatMap(id => {
    const player = world.getEntity(id) as Player | undefined;
    return player?.isValid ? [{id, player, dimension: player.dimension.id, location: player.location, rotation: player.getRotation()}] : [];
  });
  return () => {
    for (const {id, player, dimension, location, rotation} of before) {
      if (player.isValid && player.getGameMode() === GameMode.Spectator && player.dimension.id === dimension
        && sameVector(player.location, location) && sameAngles(player.getRotation(), rotation)) continue;
      release(id);
    }
  };
}

/** Move players and cameras with their targets. Runs after the commands of each tick. */
export function tickSpectators(): void {
  for (const [id, entry] of spectators) {
    const result = attempt(() => {
      const player = spectating(id), target = living(entry.target);
      // A player who stops, or whose target is gone, stays where they are. Sneaking is Java's key to stop.
      if (!player || !target || player.isSneaking || movedAway(player, entry.place)) return release(id);
      const rotation = entityRotation(target);
      if (player.dimension.id !== target.dimension.id || !sameVector(player.location, target.location) || !sameAngles(player.getRotation(), rotation)) entry.place = moveTo(player, target, rotation);
      showCamera(player, target, entry);
    });
    // The next tick tries again: a target can be in a chunk that is still loading.
    if (result.ok || failed) continue;
    failed = true;
    console.warn(`[je2be] spectate failed: ${result.error.message}`);
  }
}
