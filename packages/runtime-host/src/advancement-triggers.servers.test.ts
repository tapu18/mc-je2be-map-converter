import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { writeInitPack, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { startScenarioJava, loadScenarioDatapack } from "../../bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../bridge/src/scenario/run.ts";
import { triggerDatapack, triggerNames, knownDiffs } from "../../bridge/src/scenario/runtime-host/advancement-triggers.ts";

const bot = "TriggerAlice";
const golden = new URL("./advancement-triggers.java.json", import.meta.url);
it("matches Java trigger conditions, intermediate inventory, rewards and rejected inputs in BDS", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const java = await startScenarioJava(triggerDatapack, undefined, JavaServer.startCarpet);
  let packs: ReturnType<typeof collectDatapacks>["packs"];
  const observations: number[][] = [];
  try {
    const run = (command: string) => java.exec(command);
    const snapshot = async () => {
      const scores = (await java.dump({scores: true})).scores!;
      observations.push(triggerNames.map(n => scores.find(o => o.objective === n)?.scores.find(s => s.participant === bot)?.score ?? 0));
    };
    await run("tick freeze");
    await run("fill 5 79 5 16 79 16 stone");
    for (const n of triggerNames) await run(`scoreboard objectives add ${n} dummy`);
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);
    await loadScenarioDatapack(java, triggerDatapack, []);
    await javaTicks(java, 3);
    await snapshot();
    await run(`item replace entity ${bot} hotbar.3 with diamond 1`);
    await javaTicks(java, 2);
    await snapshot();
    // The qualifying diamond exists only between two writes before stepping Java / in one BDS callback.
    await run(`item replace entity ${bot} hotbar.3 with diamond 2`);
    await run(`item replace entity ${bot} hotbar.3 with emerald 2`);
    await javaTicks(java, 2);
    await snapshot();
    await run(`item replace entity ${bot} inventory.26 with diamond 2`);
    await javaTicks(java, 2);
    await snapshot();
    await run(`tp ${bot} 12.5 80 8.5`);
    await javaTicks(java, 25);
    await snapshot();
    await run(`effect give ${bot} hunger 3 255 true`);
    await javaTicks(java, 40);
    await run(`item replace entity ${bot} weapon.mainhand with apple 2`);
    await run(`player ${bot} use continuous`);
    await javaTicks(java, 6);
    await snapshot();
    await run(`player ${bot} stop`);
    await javaTicks(java, 3);
    await snapshot();
    await run(`player ${bot} use continuous`);
    await javaTicks(java, 40);
    await run(`player ${bot} stop`);
    await snapshot();
    await run('summon cow 10 80 8 {Tags:["probe_target"],NoAI:1b}');
    await run('summon pig 10 80 10 {Tags:["probe_wrong"],NoAI:1b}');
    await run("damage @e[tag=probe_wrong,limit=1] 1 minecraft:player_attack by " + bot);
    await javaTicks(java, 2);
    await snapshot();
    await run("damage @e[tag=probe_target,limit=1] 1 minecraft:player_attack by " + bot);
    await javaTicks(java, 2);
    await snapshot();
    // See knownDiffs.interact: record the guarded expected state independently on Java.
    await run(`item replace entity ${bot} weapon.mainhand with emerald 2`);
    await run(`execute as ${bot} if items entity @s weapon.mainhand emerald[count~{min:2}] if entity @e[type=cow,tag=probe_target] run advancement grant @s only probe:interact`);
    await snapshot();
    const converted = collectDatapacks(java.worldDirectory);
    expect(converted.report.diagnostics.map(d => d.reason)).toEqual(["advancement trigger approximated", "advancement trigger approximated"]);
    packs = converted.packs;
  } finally { await java.stop(); }
  expect(observations.at(-1)).toEqual(triggerNames.map(() => 1));
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, JSON.stringify({knownDiffs, observations}, null, 2) + "\n");
  expect({knownDiffs, observations}).toEqual(JSON.parse(readFileSync(golden, "utf8")));

  const dir = mkdtempSync(join(paths.servers, "advancement-triggers-"));
  try {
    writeInitPack(dir, {objectives: triggerNames.map(objective => ({objective, scores: []})), datapacks: {schemaVersion: 1, packs}});
    const pack = join(dir, "behavior_packs", "je2be_init");
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts", "probe.js"), `
import { GameMode, EntityDamageCause, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session, dispatchAdvancement } from "./main.js";
${layFloorSource}
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:triggers" || started) return;
  started = true;
  try {
    while (!session) await system.waitTicks(1);
    const dim = world.getDimension("overworld");
    while (!dim.isChunkLoaded({x: 8, y: 80, z: 8})) await system.waitTicks(1);
    await layFloor(dim, "fill 5 79 5 16 79 16 stone");
    const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "${bot}", GameMode.Survival);
    const inventory = p.getComponent("minecraft:inventory").container;
    const actual = [];
    const snap = () => actual.push(${JSON.stringify(triggerNames)}.map(n => session.state.scores.get(p.name, n) ?? 0));
    await system.waitTicks(3); snap();
    inventory.setItem(3, new ItemStack("minecraft:diamond", 1));
    await system.waitTicks(3); snap();
    inventory.setItem(3, new ItemStack("minecraft:diamond", 2));
    inventory.setItem(3, new ItemStack("minecraft:emerald", 2));
    await system.waitTicks(3); snap();
    inventory.setItem(35, new ItemStack("minecraft:diamond", 2));
    await system.waitTicks(3); snap();
    p.teleport({x: 12.5, y: 80, z: 8.5});
    await system.waitTicks(25); snap();
    p.addEffect("hunger", 40, {amplifier: 255, showParticles: false});
    await system.waitTicks(40);
    inventory.setItem(0, new ItemStack("minecraft:apple", 2));
    await system.waitTicks(2);
    if (!p.useItemInSlot(0)) throw Error("first use rejected");
    await system.waitTicks(6); snap();
    p.stopUsingItem();
    await system.waitTicks(4); snap();
    // BDS refuses a use for a while after the previous one, and lag changes how many ticks that takes (#1287).
    const stopped = [system.currentTick, Date.now()];
    let used = false;
    for (let ticks = 0; ticks < 60 && !(used = p.useItemInSlot(0)); ticks++) await system.waitTicks(1);
    if (!used) {
      const item = inventory.getItem(0);
      throw Error("second use rejected " + JSON.stringify({ticks: system.currentTick - stopped[0], ms: Date.now() - stopped[1],
        item: item && [item.typeId, item.amount], health: p.getComponent("minecraft:health")?.currentValue, hunger: p.getComponent("minecraft:player.hunger")?.currentValue}));
    }
    await system.waitTicks(40); p.stopUsingItem(); snap();
    const cow = dim.spawnEntity("minecraft:cow", {x: 10, y: 80, z: 8});
    const pig = dim.spawnEntity("minecraft:pig", {x: 10, y: 80, z: 10});
    pig.applyDamage(1, {cause: EntityDamageCause.entityAttack, damagingEntity: p});
    await system.waitTicks(2); snap();
    cow.applyDamage(1, {cause: EntityDamageCause.entityAttack, damagingEntity: p});
    await system.waitTicks(2); snap();
    const projected = e => session.state.host.entities().find(v => v.id === e.id);
    dispatchAdvancement(session, {trigger: "player_interacted_with_entity", player: projected(p), entity: projected(pig), item: {id: "minecraft:emerald", count: 2, max: 64}});
    dispatchAdvancement(session, {trigger: "player_interacted_with_entity", player: projected(p), entity: projected(cow), item: {id: "minecraft:emerald", count: 1, max: 64}});
    if (session.state.scores.get(p.name, "interact")) throw Error("rejected interaction awarded");
    dispatchAdvancement(session, {trigger: "player_interacted_with_entity", player: projected(p), entity: projected(cow), item: {id: "minecraft:emerald", count: 2, max: 64}});
    snap();
    console.warn("TRIGGER_RESULT " + JSON.stringify(actual));
  } catch (e) { console.warn("TRIGGER_ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 trigger_probe");
      bds.console("scriptevent probe:triggers run");
      const result = await bds.waitForLog(l => /TRIGGER_(RESULT|ERROR)/.test(l), 30_000, "trigger comparison");
      expect(result).not.toContain("TRIGGER_ERROR");
      expect(JSON.parse(result.split("TRIGGER_RESULT ")[1]!)).toEqual(observations);
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 150_000);
