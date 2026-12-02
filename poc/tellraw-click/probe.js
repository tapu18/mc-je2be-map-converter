import { CommandPermissionLevel, GameMode, system, world } from "@minecraft/server";
import { LookDuration, spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { ActionFormData } from "@minecraft/server-ui";

const overworld = () => world.getDimension("overworld");
const targetPos = { x: 8.5, y: 80, z: 10.5 };
const marker = { x: 9, y: 80, z: 8 };
const pos = { x: 8.5, y: 80, z: 8.5 };
let trial;
const enabledTrigger = new Set();

function block() {
  return overworld().getBlock(marker).typeId.replace("minecraft:", "");
}

function mark(event, observation = trial) {
  observation.trace.push([event, system.currentTick - observation.started, block()]);
}

function isProbe(target, player) {
  return trial?.target.id === target.id && trial.player.id === player?.id;
}

function form() {
  return new ActionFormData().title("Click probe").body("Choose a map action").button("Run").button("Trigger");
}

function run(player, command) {
  try {
    return player.runCommand(command).successCount;
  } catch {
    return 0;
  }
}

function generatedAction(player) {
  // A generated action uses host privileges, so the handler must enforce the source policy.
  if (player.commandPermissionLevel < CommandPermissionLevel.GameDirectors) return;
  player.runCommand("function probe_click");
}

function applyResponse(player, response) {
  if (response.canceled || !player.isValid) return;
  if (response.selection === 1) {
    if (enabledTrigger.delete(player.id)) player.runCommand("scoreboard players add @s click_trigger 3");
    return;
  }
  if (response.selection !== 0) return;
  mark("selection");
  generatedAction(player);
  mark("after-command");
}

async function show(player, observation) {
  try {
    const response = await form().show(player);
    observation.formResult = {
      canceled: response.canceled,
      reason: response.cancelationReason ?? null,
      selection: response.selection ?? null,
    };
    mark("form-response", observation);
    if (observation === trial) applyResponse(player, response);
  } catch (error) {
    observation.formResult = { error: error.name };
    mark("form-error", observation);
  }
}

world.beforeEvents.entityHurt.subscribe(event => {
  const player = event.damageSource.damagingEntity;
  if (!isProbe(event.hurtEntity, player)) return;
  event.cancel = true;
  mark("before");
  if (trial.mode !== "form") return;
  const observation = trial;
  const failed = error => { observation.beforeError = String(error); };
  try {
    form().show(player).catch(failed);
  } catch (error) {
    failed(error);
  }
});

world.afterEvents.entityHitEntity.subscribe(event => {
  const player = event.damagingEntity;
  if (!isProbe(event.hitEntity, player)) return;
  mark("after");
  if (trial.mode === "target") {
    generatedAction(player);
    mark("after-command");
    return;
  }
  player.sendMessage("Choose a map action");
  mark("chat");
  const observation = trial;
  system.run(() => {
    mark("deferred-show", observation);
    void show(player, observation);
  });
});

function reset(player) {
  overworld().runCommand("setblock 9 80 8 air");
  overworld().runCommand("scoreboard players set ClickProbe click_probe 0");
  player.teleport(pos);
}

async function interaction(player, target, mode) {
  reset(player);
  player.lookAtLocation({ ...targetPos, y: targetPos.y + 0.8 }, LookDuration.Continuous);
  await system.waitTicks(2);
  trial = { player, target, mode, trace: [], started: system.currentTick, beforeError: null, formResult: "pending" };
  const aimed = player.getEntitiesFromViewDirection({ maxDistance: 4 }).some(hit => hit.entity.id === target.id);
  const accepted = player.attack();
  mark("returned");
  await system.waitTicks(20);
  if (mode === "form" && trial.formResult === "pending") mark("no-response");
  const { trace, beforeError, formResult } = trial;
  return { aimed, accepted, trace: trace.slice(), beforeError, ...(mode === "form" ? { formResult } : {}) };
}

async function compare() {
  const dim = overworld();
  dim.runCommand("fill 5 79 5 12 79 13 stone");
  const target = dim.spawnEntity("probe:target", targetPos);
  dim.runCommand("scoreboard objectives add click_probe dummy");
  const trigger = world.scoreboard.addObjective("click_trigger");
  const player = spawnSimulatedPlayer({ ...pos, dimension: dim }, "ClickProbe", GameMode.Survival);
  try {
    reset(player);
    const objective = world.scoreboard.getObjective("click_probe");
    const read = () => [objective.getScore(player), block()];
    const permission = [];
    for (const level of [CommandPermissionLevel.Any, CommandPermissionLevel.GameDirectors]) {
      player.commandPermissionLevel = level;
      reset(player);
      const direct = run(player, "setblock ~1 ~ ~ diamond_block");
      const directBlock = block();
      const fn = run(player, "function probe_click");
      const raw = read();
      reset(player);
      generatedAction(player);
      permission.push({ level: player.commandPermissionLevel, direct, directBlock, fn, raw, gated: read() });
    }
    const formTrial = await interaction(player, target, "form");
    // The GameTest player has no UI input. Feed selections to the same handler at a known tick.
    trial = { ...trial, trace: [], started: system.currentTick };
    mark("before-selection");
    await Promise.resolve().then(() => applyResponse(player, { canceled: false, selection: 0 }));
    mark("after-selection");
    const injected = { trace: trial.trace.slice(), effect: read() };
    await system.waitTicks(20);
    const targetTrial = await interaction(player, target, "target");
    const targetEffect = read();

    player.commandPermissionLevel = CommandPermissionLevel.Any;
    trigger.setScore(player, 0);
    const native = run(player, "trigger click_trigger add 3");
    enabledTrigger.add(player.id);
    applyResponse(player, { canceled: true, selection: 1 });
    const canceled = trigger.getScore(player);
    applyResponse(player, { canceled: false, selection: 1 });
    const selected = trigger.getScore(player);
    applyResponse(player, { canceled: false, selection: 1 });
    const repeated = trigger.getScore(player);
    return {
      permission, form: formTrial, injected, target: { ...targetTrial, effect: targetEffect },
      trigger: { native, canceled, selected, repeated },
    };
  } finally {
    trial = undefined;
    player.disconnect();
  }
}

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "probe:click") return;
  compare().then(
    result => console.log("TELLRAW_PROBE " + JSON.stringify({ result })),
    error => console.log("TELLRAW_PROBE " + JSON.stringify({ error: String(error) + "\n" + error.stack })),
  );
});
