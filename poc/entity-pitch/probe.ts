import { system, world, type Entity, type VanillaEntityIdentifier } from "@minecraft/server";
import { applyTransform, entityRotation, trackEntityNbt } from "../../packages/runtime-host/src/entity-nbt.ts";

trackEntityNbt();
const delays = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 40];
const kinds = ["armor_stand", "pig", "probe:marker", "host_stand"];
const snapshot = (entity: Entity) => ({pitch: entity.getRotation().x, yaw: entity.getRotation().y,
  logicalPitch: entityRotation(entity).x});

async function probe() {
  const d = world.getDimension("overworld");
  d.runCommand("fill 0 89 0 31 89 31 stone");
  const actors = kinds.map((kind, i) => {
    const e = d.spawnEntity(kind === "host_stand" ? "minecraft:armor_stand" : (kind.includes(":") ? kind : `minecraft:${kind}`) as VanillaEntityIdentifier, {x: 4 + i * 6, y: 90, z: 4});
    e.addTag(`pitch_${i}`);
    // No players or AI targets in this test world; pig AI remains enabled.
    if (kind === "host_stand") applyTransform(e, {rotation: [30, -60]});
    else e.runCommand("tp @s ~ ~ ~ 30 -60");
    return {kind, e, i};
  });
  const start = system.currentTick;
  for (let delay = 0; delay <= 40; delay++) {
    if (delay) await system.waitTicks(1);
    if (!delays.includes(delay)) continue;
    for (const {kind, e, i} of actors) {
      const row = {kind, delay: system.currentTick - start, ...snapshot(e)};
      // Separate mover keeps target's rotation intact; literal rotation is the control.
      const moves = [];
      for (const mode of ["at", "rotated_as", "literal"]) {
        const mover = d.spawnEntity("probe:marker" as VanillaEntityIdentifier, {x: 4.25 + i * 6, y: 100.25, z: 20.25});
        mover.addTag("pitch_mover");
        const before = mover.location;
        d.runCommand(mode === "literal"
          ? `execute as @e[tag=pitch_mover] at @s rotated 30 -60 run tp @s ^ ^ ^4`
          : mode === "rotated_as"
          ? `execute as @e[tag=pitch_mover] at @s rotated as @e[tag=pitch_${i},c=1] run tp @s ^ ^ ^4`
          : `execute at @e[tag=pitch_${i},c=1] positioned ${before.x} ${before.y} ${before.z} run tp @e[tag=pitch_mover] ^ ^ ^4`);
        const after = mover.location;
        moves.push([after.x - before.x, after.y - before.y, after.z - before.z]);
        mover.remove();
      }
      console.log("PITCH_ROW " + JSON.stringify({...row, moves}));
    }
  }
  const tracked = actors.find(row => row.kind === "host_stand")!.e;
  tracked.runCommand("tp @s ~ ~ ~ 30 20");
  console.log("PITCH_OVERWRITE " + JSON.stringify({delay: 0, ...snapshot(tracked)}));
  await system.waitTicks(1);
  console.log("PITCH_OVERWRITE " + JSON.stringify({delay: 1, ...snapshot(tracked)}));
  for (const {e} of actors) e.remove();
  console.log("PITCH_DONE");
}
system.afterEvents.scriptEventReceive.subscribe(ev => {
  if (ev.id === "probe:pitch") void probe().catch(error => console.log("PITCH_ERROR " + String(error)));
});
