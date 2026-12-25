import { system, world } from "@minecraft/server";
import { RuntimeState } from "../../packages/core/src/runtime/command.ts";
import { loadDatapacks, type Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { nbt } from "../../packages/core/src/nbt/nbt.ts";
import { RuntimeSession } from "../../packages/runtime-host/src/host.ts";
import { runTick } from "../../packages/runtime-host/src/loop.ts";
import { tickDeadline } from "../../packages/runtime-host/src/tick-budget.ts";
import { projectAllScores } from "../../packages/runtime-host/src/holders.ts";
import { commitState, restoreState } from "../../packages/runtime-host/src/persistence.ts";
import { profile, resetProfile, costLimits } from "./profile.ts";
import { datapacks, nativeCommands, blockStates } from "./fixture.js";

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:tick-cost") return;
  const config = JSON.parse(event.message) as {id: string; lines: number; entities: number; samples: number; warmup: number; mode: "default" | "extended" | "guarded"};
  try {
    costLimits.extended = config.mode !== "default";
    const dimension = world.getDimension("overworld");
    for (const entity of dimension.getEntities()) entity.remove();
    dimension.runCommand("gamerule domobspawning false");
    dimension.runCommand("fill 0 -60 0 15 -60 15 stone");
    dimension.runCommand("fill 0 -59 0 15 -56 15 air");
    world.clearDynamicProperties();
    for (const objective of world.scoreboard.getObjectives()) world.scoreboard.removeObjective(objective);
    const state = new RuntimeState();
    state.scores.addObjective("bench");
    state.scores.set("#value", "bench", 0);
    state.scores.set("#one", "bench", 1);
    state.scores.set("#gate", "bench", 0);
    state.storage.values.set("bench:state", nbt.compound({value: nbt.int(0)}));
    for (let i = 0; i < config.entities; i++) {
      const entity = dimension.spawnEntity("minecraft:armor_stand", {x: i % 14 + .5, y: -59, z: Math.floor(i / 14) + .5});
      entity.addTag("bench");
    }
    loadDatapacks(state, datapacks as Datapacks);
    state.functionTags.set("minecraft:tick", [`bench:tick${config.lines}`]);
    const native = new Map<string, string>(nativeCommands);
    const session = new RuntimeSession(state, source => {
      const command = native.get(source);
      return command === undefined ? undefined : {command, completion: "synchronous"};
    }, {blockStates});
    projectAllScores(state);
    const properties = {get: (key: string) => world.getDynamicProperty(key), set: (key: string, value?: string) => world.setDynamicProperty(key, value)};
    commitState(properties, state);
    let iteration = 0, previousTick = system.currentTick, previousTime = Date.now();
    let batch: unknown[] = [];
    const handle = system.runInterval(() => {
      try {
        const tick = system.currentTick, now = Date.now();
        resetProfile();
        const start = Date.now();
        let coreError: string | undefined;
        const timeExpired = config.mode === "extended" ? () => false : tickDeadline(start);
        try { runTick(session, timeExpired); } catch (error) { coreError = String(error); session.halt(); }
        const commitStart = Date.now();
        if (!coreError) commitState(properties, state);
        const end = Date.now();
        const totalMs = end - start, commitMs = end - commitStart;
        if (coreError && config.mode === "extended") throw Error(coreError);
        const sample = {tick, gap: tick - previousTick, intervalMs: now - previousTime, totalMs, commitMs, ...profile,
          coreMs: profile.commandMs - profile.selectorMs - profile.nativeMs - profile.beforeNativeMs,
          hostMs: commitStart - start - profile.commandMs + profile.beforeNativeMs};
        if (iteration >= config.warmup || coreError) batch.push(sample);
        iteration++; previousTick = tick; previousTime = now;
        if (coreError || batch.length === 10 || iteration === config.warmup + config.samples) {
          console.warn(`TICK_SAMPLES ${JSON.stringify({id: config.id, samples: batch})}`); batch = [];
        }
        if (coreError || iteration === config.warmup + config.samples) {
          system.clearRun(handle);
          const restored = restoreState(properties)!;
          const expected = iteration * config.lines / 5;
          const entities = dimension.getEntities({tags: ["bench"]});
          const effectsEqual = state.scores.get("#value", "bench") === expected && restored.scores.get("#value", "bench") === expected
            && entities.length === config.entities && entities.every(entity => state.scores.get(entity.id, "bench") === expected && restored.scores.get(entity.id, "bench") === expected)
            && dimension.getBlock({x: 20, y: -59, z: 0})?.typeId === "minecraft:gold_block"
            && restored.storage.values.get("bench:state")?.value.get("value")?.value === 1;
          const saved = restored.scores.get("#value", "bench");
          const ok = coreError ? /(?:branch|time) budget exceeded/.test(coreError) && saved === (iteration - 1) * config.lines / 5 : effectsEqual;
          console.warn(`TICK_DONE ${JSON.stringify({id: config.id, ok, completed: !coreError, coreError: coreError ?? null, expected, actual: state.scores.get("#value", "bench"), saved, entities: entities.length, entityExamples: entities.slice(0, 3).map(e => ({position: e.location, score: state.scores.get(e.id, "bench"), below: dimension.getBlock({x: Math.floor(e.location.x), y: Math.floor(e.location.y - 1), z: Math.floor(e.location.z)})?.typeId})), storage: restored.storage.values.get("bench:state")?.value.get("value")?.value})}`);
        }
      } catch (error) { system.clearRun(handle); console.error(`TICK_ERROR ${String(error)}`); }
    }, 1);
  } catch (error) { console.error(`TICK_ERROR ${String(error)}`); }
});

// #648: what one delegated setblock costs with and without the context prefix the host adds.
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:native-cost") return;
  const {calls} = JSON.parse(event.message) as {calls: number};
  const dimension = world.getDimension("overworld");
  const forms = {
    prefixed: (block: string) => `execute in overworld positioned 0.0 0.0 0.0 rotated 0.0 0.0 anchored feet run setblock 20 -59 0 minecraft:${block}`,
    plain: (block: string) => `setblock 20 -59 0 minecraft:${block}`,
  };
  const results: Record<string, {ms: number; successes: number}> = {};
  // Two rounds in alternating order, so warm-up does not favour one form.
  for (const order of [["prefixed", "plain"], ["plain", "prefixed"]] as const) for (const name of order) {
    let successes = 0;
    const start = Date.now();
    for (let i = 0; i < calls; i++) successes += dimension.runCommand(forms[name](i % 2 ? "gold_block" : "iron_block")).successCount;
    const entry = results[name] ??= {ms: 0, successes: 0};
    entry.ms += Date.now() - start; entry.successes += successes;
  }
  console.warn(`NATIVE_COST ${JSON.stringify({calls: calls * 2, results, block: dimension.getBlock({x: 20, y: -59, z: 0})?.typeId})}`);
});
