import {system, world, type Entity} from "@minecraft/server";

interface FallSample {
  dimension: string;
  y: number;
  distance: number;
  tick: number;
}

interface SleepSample {
  sleeping: boolean;
  ticks: number;
}

const falls = new Map<string, FallSample>();
const sleeps = new Map<string, SleepSample>();

export function fallDistance(entity: Entity): number {
  if (entity.isOnGround || entity.isInWater) return 0;
  const previous = falls.get(entity.id);
  return previous?.dimension === entity.dimension.id ? previous.distance : 0;
}

export const sleepTimer = (entity: Entity): number => sleeps.get(entity.id)?.ticks ?? 0;

function sampleFall(entity: Entity, dimension: string, tick: number): void {
  const id = entity.id;
  const previous = falls.get(id);
  const {y} = entity.location;
  let distance = 0;
  if (previous?.dimension === dimension && previous.tick === tick - 1 && !entity.isOnGround && !entity.isInWater) {
    const climbing = entity.isClimbing;
    // Java clears the accumulated distance on a climbable block before adding this tick's descent.
    distance = climbing ? 0 : previous.distance;
    const drop = previous.y - y;
    // In free fall the position delta and vertical velocity agree closely. Ignore jumps from teleportation;
    // leave room for friction, rounding and differences in when Bedrock exposes an actor's velocity.
    if (drop > 0 && (climbing || entity.isFalling) && Math.abs(drop + entity.getVelocity().y) <= 0.2) {
      distance += Math.fround(drop);
    }
  }
  falls.set(id, {dimension, y, distance, tick});
}

function sampleSleep(player: Entity): void {
  const previous = sleeps.get(player.id);
  if (player.isSleeping) {
    sleeps.set(player.id, {sleeping: true, ticks: previous?.sleeping ? Math.min(previous.ticks + 1, 100) : 1});
  } else if (previous?.sleeping && world.getTimeOfDay() < 12_000) {
    // Normal morning wake-up leaves a short cooldown in Java. Nighttime interruptions reset immediately.
    sleeps.set(player.id, {sleeping: false, ticks: previous.ticks === 100 ? 101 : 100});
  } else if (previous && !previous.sleeping && previous.ticks < 109) {
    previous.ticks++;
  } else {
    sleeps.delete(player.id);
  }
}

export function trackEntityMotionNbt(dimensions: readonly string[]): void {
  const forget = (id: string) => {
    falls.delete(id);
    sleeps.delete(id);
  };
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => forget(removedEntityId));
  world.afterEvents.playerLeave.subscribe(({playerId}) => forget(playerId));
  world.afterEvents.entityDie.subscribe(({deadEntity}) => forget(deadEntity.id));
  // Register before the runtime tick so its commands see the current counters.
  system.runInterval(() => {
    const tick = system.currentTick;
    for (const id of dimensions) {
      const dimension = world.getDimension(id);
      for (const entity of dimension.getEntities()) {
        if (entity.isValid) sampleFall(entity, dimension.id, tick);
      }
    }
    for (const player of world.getAllPlayers()) sampleSleep(player);
  }, 1);
}
