// GameTest の試験用プレイヤーを動かすだけのパック（ベータ）。計測は probe-player.js（安定版）が行う。
import { GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
let player;
system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
 if (id !== "attr:input") return;
 const { op, args = [] } = JSON.parse(message);
 if (op === "spawn") player = spawnSimulatedPlayer({ x: 4.5, y: -60, z: 4.5, dimension: world.getDimension("overworld") }, "Bot", GameMode.Survival);
 else if (op === "sneak") player.isSneaking = args[0];
 else if (op === "attack") player.attackEntity(player.dimension.getEntities({ tags: [args[0]] })[0]);
 else player[op](...args);
});
