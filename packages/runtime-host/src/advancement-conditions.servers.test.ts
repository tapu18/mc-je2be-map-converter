import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MappingLookup, parseSnbt, serializeStorage, type MappingTables, type NbtCompound } from "@je2be/core";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { writeInitPack, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { jsonLines } from "../../bridge/src/poc-kit.ts";
import { startScenarioJava, loadScenarioDatapack } from "../../bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../bridge/src/scenario/run.ts";
import { combatTrials, conditionDatapack, conditionNames, drinkTrials, itemArgument, itemTrials } from "../../bridge/src/scenario/runtime-host/advancement-conditions.ts";

const bot = "CondAlice";
const golden = new URL("./advancement-conditions.java.json", import.meta.url);
const tables: MappingTables = JSON.parse(readFileSync(paths.mappings, "utf8"));
type Results = Record<string, string[]>;

async function recordJava(): Promise<{results: Results; converted: ReturnType<typeof collectDatapacks>}> {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const java = await startScenarioJava(conditionDatapack, undefined, JavaServer.startCarpet);
  try {
    const run = (command: string) => java.exec(command);
    const results: Results = {};
    const observe = async (trial: string) => {
      const scores = (await java.dump({scores: true})).scores!;
      results[trial] = conditionNames.filter(n => scores.find(o => o.objective === n)?.scores.find(s => s.participant === bot)?.score === 1);
    };
    const reset = async () => {
      await run(`advancement revoke ${bot} everything`);
      for (const n of conditionNames) await run(`scoreboard players set ${bot} ${n} 0`);
    };
    const empty = async () => { await run(`clear ${bot}`); await javaTicks(java, 2); await reset(); };
    await run("tick freeze");
    await run("fill 0 79 0 20 79 20 stone");
    for (const n of conditionNames) await run(`scoreboard objectives add ${n} dummy`);
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);
    await loadScenarioDatapack(java, conditionDatapack, []);
    for (const [trial, stack] of Object.entries(itemTrials)) {
      await empty();
      if (stack.beside) await run(`item replace entity ${bot} hotbar.4 with ${stack.beside}`);
      await run(`item replace entity ${bot} hotbar.3 with ${itemArgument(stack)}`);
      await javaTicks(java, 2);
      await observe(trial);
    }
    for (const [trial, stack] of Object.entries(drinkTrials)) {
      await empty();
      await run(`item replace entity ${bot} weapon.mainhand with ${itemArgument(stack)}`);
      await javaTicks(java, 2);
      await reset();
      await run(`player ${bot} use continuous`);
      await javaTicks(java, 44);
      await run(`player ${bot} stop`);
      await javaTicks(java, 2);
      await observe(trial);
    }
    for (const [trial, steps] of Object.entries(combatTrials)) {
      await empty();
      await run(`effect give ${bot} instant_health 1 10 true`);
      await run('summon cow 12 80 8 {Tags:["target","mob"],NoAI:1b}');
      await run('summon pig 12 80 12 {Tags:["mob"],NoAI:1b}');
      await run('summon skeleton 4 80 8 {Tags:["target","mob","shooter"],NoAI:1b,equipment:{mainhand:{id:"minecraft:stone",count:1}}}');
      await javaTicks(java, 12);
      for (const step of steps) {
        if ("wait" in step) { await javaTicks(java, step.wait); continue; }
        const victim = step.victim === "player" ? bot : `@e[type=${step.victim},tag=mob,limit=1]`;
        const by = step.by === "player" ? bot : "@e[tag=shooter,limit=1]";
        if (step.projectile) await run(`summon ${step.projectile} 4 90 4 {Tags:["mob","projectile"],NoGravity:1b}`);
        const source = step.projectile ? `${step.projectile === "arrow" ? "arrow" : "thrown"} by @e[tag=projectile,limit=1] from ${by}`
          : step.by ? `${step.by === "player" ? "player" : "mob"}_attack by ${by}` : "generic";
        const reply = await run(step.amount === "kill" ? `kill ${victim}` : `damage ${victim} ${step.amount} ${source}`);
        expect(reply, trial).toMatch(/^(Applied|Killed)/);
      }
      await javaTicks(java, 2);
      await observe(trial);
      await run("kill @e[tag=mob]");
      await javaTicks(java, 25);
      await run("kill @e[type=!player]");
    }
    return {results, converted: collectDatapacks(java.worldDirectory, {mappings: new MappingLookup(tables), blocksJson: paths.blocksReport})};
  } finally { await java.stop(); }
}

it("matches Java's combat triggers and item conditions in BDS (#667)", async () => {
  const {results, converted} = await recordJava();
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, "{\n" + Object.entries(results).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n");
  expect(results).toEqual(JSON.parse(readFileSync(golden, "utf8")));
  // Every condition is seen both met and unmet.
  expect(conditionNames.filter(n => !Object.values(results).some(r => r.includes(n)))).toEqual([]);
  expect(converted.report.diagnostics.filter(d => d.reason === "advancement trigger unsupported")).toEqual([]);

  const stored = (trials: typeof itemTrials) => Object.entries(trials).map(([trial, {item, components, beside}]) =>
    ({trial, item, beside, ...(components && {components: serializeStorage(parseSnbt(components) as NbtCompound)})}));
  const dir = mkdtempSync(join(paths.servers, "advancement-conditions-"));
  try {
    writeInitPack(dir, {objectives: conditionNames.map(objective => ({objective, scores: []})), datapacks: {schemaVersion: 1, packs: converted.packs}, items: tables.items});
    const pack = join(dir, "behavior_packs", "je2be_init");
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts", "probe.js"), `
import { GameMode, EntityDamageCause, ItemStack, system, world } from "@minecraft/server";
import { LookDuration, spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session } from "./main.js";
const names = ${JSON.stringify(conditionNames)};
let started = false, count = 0;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:conditions" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld"), start = {x: 8.5, y: 80, z: 8.5};
    while (!session || !dim.isChunkLoaded(start)) await system.waitTicks(1);
    // The floor spans four chunks, and a fill that touches an unloaded one places nothing without throwing: the mobs then fall away from the shots (#1336).
    for (let t = 0; dim.runCommand("fill 0 79 0 20 79 20 stone").successCount === 0; t++) {
      if (t === 400) throw Error("no floor: loaded chunks " + JSON.stringify([[0, 0], [16, 0], [0, 16], [16, 16]].map(([x, z]) => dim.isChunkLoaded({x, y: 79, z}))));
      await system.waitTicks(1);
    }
    const stackOf = ({item, components}) => {
      const stack = new ItemStack("minecraft:" + item);
      if (components) stack.setDynamicProperty("je2be:item_components", components);
      return stack;
    };
    // Why the host reads projectiles in the before event.
    const shots = {};
    // Each trial logs its hits, deaths and steps, so that a failure tells a missed shot from a lost record (#1156).
    let current;
    const log = (kind, data) => console.warn("CONDITION_EVENT " + JSON.stringify({trial: current, tick: system.currentTick, kind, ...data}));
    const state = e => e.isValid ? {baby: e.hasComponent("minecraft:is_baby"), health: e.getComponent("minecraft:health")?.currentValue, at: e.location} : "invalid";
    const hurt = new Set();
    world.afterEvents.entityHurt.subscribe(({hurtEntity, damage, damageSource: {cause, damagingEntity, damagingProjectile}}) => {
      if (damagingProjectile) shots[damagingProjectile.typeId] = {valid: damagingProjectile.isValid, attacker: damagingEntity?.typeId};
      if (damagingProjectile) hurt.add(hurtEntity.id + " " + damagingProjectile.typeId);
      if (current) log("hurt", {victim: hurtEntity.typeId, damage, cause, by: damagingEntity?.typeId, projectile: damagingProjectile?.typeId});
    });
    world.afterEvents.entityDie.subscribe(({deadEntity, damageSource: {cause, damagingEntity}}) => {
      if (current) log("die", {victim: deadEntity.typeId, cause, by: damagingEntity?.typeId});
    });
    world.afterEvents.entityRemove.subscribe(({typeId}) => { if (current) log("remove", {type: typeId}); });
    const unspawnable = ["arrow", "snowball", "fireball", "small_fireball", "wither_skull"].filter(type => {
      try { dim.spawnEntity("minecraft:" + type, {x: 2.5, y: 82, z: 2.5}).remove(); return false; } catch { return true; }
    });
    // A new player per trial starts without advancements or scores.
    const trial = async (name, run) => {
      const p = spawnSimulatedPlayer({...start, dimension: dim}, "${bot}" + count++, GameMode.Survival);
      current = name;
      try {
        await system.waitTicks(3);
        await run(p, p.getComponent("minecraft:inventory").container);
        await system.waitTicks(3);
        console.warn("CONDITION_TRIAL " + JSON.stringify({name, met: names.filter(n => session.state.scores.get(p.name, n) === 1)}));
      } finally { current = undefined; p.disconnect(); await system.waitTicks(2); }
    };
    for (const t of ${JSON.stringify(stored(itemTrials))}) await trial(t.trial, async (p, inventory) => {
      if (t.beside) inventory.setItem(4, stackOf({item: t.beside}));
      inventory.setItem(3, stackOf(t));
    });
    for (const t of ${JSON.stringify(stored(drinkTrials))}) await trial(t.trial, async (p, inventory) => {
      // The inventory criteria are not part of this trial.
      for (const [id, d] of session.state.advancements.definitions) for (const [c, v] of Object.entries(d.triggers))
        if (v.trigger === "inventory_changed") delete d.triggers[c];
      p.lookAtLocation({...p.location, y: 88}, LookDuration.Continuous);
      inventory.setItem(0, stackOf(t));
      await system.waitTicks(2);
      if (!p.useItemInSlot(0)) throw Error("drink rejected");
      // A potion takes 32 ticks and leaves a glass bottle.
      for (let t = 0; t < 80 && inventory.getItem(0)?.typeId === "minecraft:potion"; t++) await system.waitTicks(1);
      if (inventory.getItem(0)?.typeId === "minecraft:potion") throw Error("drink did not complete");
      p.stopUsingItem();
    });
    for (const [name, steps] of ${JSON.stringify(Object.entries(combatTrials))}) await trial(name, async p => {
      const spawn = (type, x, z, ...tags) => {
        // About 1 in 18 cows spawns as a calf, and a projectile flies over it (#1156).
        let e = dim.spawnEntity("minecraft:" + type, {x, y: 80, z});
        for (let i = 0; e.hasComponent("minecraft:is_baby"); i++) {
          if (i === 20) throw Error(name + ": no adult " + type);
          e.remove();
          e = dim.spawnEntity("minecraft:" + type, {x, y: 80, z});
        }
        for (const tag of tags) e.addTag(tag);
        e.addEffect("slowness", 400, {amplifier: 255, showParticles: false});
        e.addEffect("fire_resistance", 400, {showParticles: false});
        return e;
      };
      const mobs = {cow: spawn("cow", 12.5, 8.5, "target"), pig: spawn("pig", 12.5, 12.5), mob: spawn("skeleton", 2.5, 8.5, "target"), player: p};
      mobs.mob.runCommand("replaceitem entity @s slot.weapon.mainhand 0 stone 1");
      await system.waitTicks(12);
      for (const step of steps) {
        if (step.wait) { await system.waitTicks(step.wait); continue; }
        const victim = mobs[step.victim], by = mobs[step.by];
        log("step", {step, victim: state(victim), ...(by && {by: state(by)})});
        if (step.amount === "kill") victim.runCommand("kill @s");
        else if (step.projectile) {
          if (step.amount > 1) victim.getComponent("minecraft:health").setCurrentValue(1);
          const {x, y, z} = victim.location, hit = victim.id + " minecraft:" + step.projectile;
          hurt.delete(hit);
          const shot = dim.spawnEntity("minecraft:" + step.projectile, {x, y: y + 0.7, z: z - 1.8});
          const projectile = shot.getComponent("minecraft:projectile");
          projectile.owner = by;
          projectile.shoot({x: 0, y: 0, z: 1});
          // The next step needs the hit, so a miss fails here rather than as a missing record.
          for (let t = 0; t < 20 && !hurt.has(hit); t++) await system.waitTicks(1);
          if (!hurt.has(hit)) throw Error(name + ": the " + step.projectile + " missed the " + step.victim + " " + JSON.stringify(state(victim)));
          await system.waitTicks(3);
        } else if (!victim.applyDamage(step.amount, by ? {cause: EntityDamageCause.entityAttack, damagingEntity: by} : {cause: EntityDamageCause.none})) throw Error(name + ": damage rejected");
      }
      await system.waitTicks(3);
      for (const e of dim.getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
    });
    console.warn("CONDITION_PROJECTILES " + JSON.stringify({shots, unspawnable}));
    console.warn("CONDITION_DONE");
  } catch (e) { console.warn("CONDITION_DONE ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 condition_probe");
      bds.console("scriptevent probe:conditions run");
      const done = await bds.waitForLog(l => l.includes("CONDITION_DONE"), 120_000, "condition comparison");
      const met: Results = Object.fromEntries(jsonLines<{name: string; met: string[]}>(bds.log, "CONDITION_TRIAL").map(({name, met}) => [name, met]));
      // The events of a trial that differs, or of the trial that stopped the run (#1156).
      const events = jsonLines<{trial: string}>(bds.log, "CONDITION_EVENT");
      const failed = new Set(Object.keys(results).filter(k => k in met && JSON.stringify(met[k]) !== JSON.stringify(results[k])));
      if (done.includes("ERROR") && events.length) failed.add(events.at(-1)!.trial);
      if (failed.size) console.log(events.filter(e => failed.has(e.trial)).map(e => JSON.stringify(e)).join("\n"));
      expect(done).not.toContain("ERROR");
      expect(bds.log.filter(l => l.includes("advancement event stopped"))).toEqual([]);
      expect(met).toEqual(results);
      expect(jsonLines(bds.log, "CONDITION_PROJECTILES")).toEqual([{
        shots: {"minecraft:arrow": {valid: false, attacker: "minecraft:skeleton"}, "minecraft:snowball": {valid: false, attacker: "minecraft:snowball"}},
        unspawnable: ["fireball", "small_fireball", "wither_skull"],
      }]);
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 300_000);
