import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MappingLookup } from "@je2be/core";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { writeInitPack, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../bridge/src/scenario/run.ts";
import type { ScenarioDatapack } from "../../bridge/src/scenario/types.ts";

const bot = "ConsumeProbe";
const nonConsumables = {bow: "release", crossbow: "complete", trident: "release", spyglass: "release"};
const trials: {name: string; java?: string; bedrock?: string}[] = [
  ...Object.keys(nonConsumables).map(name => ({name})),
  {name: "bread"}, {name: "honey_bottle"}, {name: "potion", java: 'potion[potion_contents={potion:"minecraft:water"}]'},
  {name: "milk_bucket"}, {name: "beetroot_soup"}, {name: "mushroom_stew"}, {name: "suspicious_stew"},
  {name: "beetroot"}, {name: "cookie"}, {name: "tropical_fish"}, {name: "golden_apple"},
  {name: "custom", java: "stick[consumable={consume_seconds:1.6}]", bedrock: "stick"},
];
// All remaining Java 26.3 vanilla item IDs with minecraft:consumable in the item reports.
const otherFood = [
  "apple", "baked_potato", "beef", "carrot", "chicken", "chorus_fruit", "cod", "cooked_beef",
  "cooked_chicken", "cooked_cod", "cooked_mutton", "cooked_porkchop", "cooked_rabbit", "cooked_salmon",
  "dried_kelp", "enchanted_golden_apple", "glow_berries", "golden_carrot", "melon_slice", "mutton",
  "ominous_bottle", "poisonous_potato", "porkchop", "potato", "pufferfish", "pumpkin_pie", "rabbit",
  "rabbit_stew", "rotten_flesh", "salmon", "spider_eye", "sweet_berries",
];
const bedrockTrials = [...trials, ...otherFood.map(name => ({name}))];
const pack: ScenarioDatapack = {functions: {}, advancements: {}};
for (const {name} of [...trials, {name: "any"}]) {
  const id = name === "custom" ? "stick" : name;
  pack.advancements![`consume:${name}`] = {
    criteria: {test: {trigger: "minecraft:consume_item", ...(name !== "any" && {conditions: {item: {items: `minecraft:${id}`}}})}},
    rewards: {function: `consume:${name}`},
  };
  pack.functions[`consume:${name}`] = [`scoreboard players add @s ${name} 1`];
}

it("compares item-specific and wildcard consumption with Java and observes BDS completion events", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const java = await startScenarioJava(pack, undefined, JavaServer.startCarpet);
  const objectives = ["any", ...trials.map(t => t.name)];
  const expected: Record<string, number[]> = {};
  let converted: ReturnType<typeof collectDatapacks>;
  try {
    const run = (command: string) => java.exec(command);
    await run("tick freeze");
    await run("tick rate 100");
    await run("fill 5 79 5 16 79 16 stone");
    for (const objective of objectives) await run(`scoreboard objectives add ${objective} dummy`);
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);
    await run(`player ${bot} look at 8.5 88 8.5`);
    await loadScenarioDatapack(java, pack, []);
    for (const {name, java: item = name} of trials) {
      for (const objective of objectives) await run(`scoreboard players set ${bot} ${objective} 0`);
      await run(`advancement revoke ${bot} everything`);
      await run(`effect give ${bot} hunger 2 255 true`);
      await javaTicks(java, 40);
      await run(`item replace entity ${bot} hotbar.1 with arrow 8`);
      await run(`item replace entity ${bot} weapon.mainhand with ${item}`);
      await run(`player ${bot} use continuous`);
      await javaTicks(java, 44);
      await run(`player ${bot} stop`);
      await javaTicks(java, 2);
      const {scores} = await java.dump({scores: true});
      expected[name] = objectives.map(n => scores?.find(o => o.objective === n)?.scores.find(s => s.participant === bot)?.score ?? 0);
    }
    converted = collectDatapacks(java.worldDirectory, {
      mappings: new MappingLookup(JSON.parse(readFileSync(paths.mappings, "utf8"))),
      blocksJson: paths.blocksReport,
    });
  } finally {
    await java.stop();
  }

  const dir = mkdtempSync(join(paths.servers, "consume-item-"));
  try {
    writeInitPack(dir, {objectives: objectives.map(objective => ({objective, scores: []})), datapacks: {schemaVersion: 1, packs: converted.packs}});
    const init = join(dir, "behavior_packs", "je2be_init");
    const manifestPath = join(init, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(init, "scripts", "probe.js"), `
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { LookDuration, spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session } from "./main.js";
${layFloorSource}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:consume") return;
  try {
    const dim = world.getDimension("overworld");
    const start = {x: 8.5, y: 80, z: 8.5};
    while (!session || !dim.isChunkLoaded(start)) await system.waitTicks(1);
    await layFloor(dim, "fill 5 79 5 16 79 16 stone");
    const byPlayer = new Map();
    for (const [event, label] of [["itemStartUse", "start"], ["itemCompleteUse", "complete"], ["itemReleaseUse", "release"]]) {
      world.afterEvents[event].subscribe(e => {
        byPlayer.get(e.source.id)?.push([label, e.itemStack.typeId, !!e.itemStack.getComponent("minecraft:food")]);
      });
    }
    // Diagnostics for #1151: what happened to the hotbar slot and the player, kept out of the trace the test compares.
    const notes = new Map();
    world.afterEvents.playerInventoryItemChange.subscribe(e => {
      if (e.slot === 0) notes.get(e.player.id)?.push(["slot0", system.currentTick, e.beforeItemStack?.typeId ?? null, e.itemStack?.typeId ?? null]);
    });
    world.afterEvents.entityDie.subscribe(e => {
      notes.get(e.deadEntity.id)?.push(["die", system.currentTick, e.damageSource.cause]);
    });
    async function trial({name, bedrock = name}, i) {
      const p = spawnSimulatedPlayer({...start, x: 6.5 + i % 6, dimension: dim}, "${bot}" + i, GameMode.Survival);
      const trace = [];
      const note = [["spawn", system.currentTick]];
      byPlayer.set(p.id, trace);
      notes.set(p.id, note);
      try {
        const inventory = p.getComponent("minecraft:inventory").container;
        p.lookAtLocation({...p.location, y: 88}, LookDuration.Continuous);
        p.addEffect("hunger", 40, {amplifier: 255, showParticles: false});
        // Food needs a player who is not full.
        const hunger = p.getComponent("minecraft:player.hunger");
        for (let t = 0; t < 80 && hunger.currentValue >= hunger.effectiveMax; t++) await system.waitTicks(1);
        if (hunger.currentValue >= hunger.effectiveMax) throw Error("${bot}" + i + " stayed full");
        inventory.setItem(1, new ItemStack("minecraft:arrow", 8));
        inventory.setItem(0, new ItemStack("minecraft:" + bedrock));
        await system.waitTicks(2);
        const set = inventory.getItem(0)?.typeId ?? null;
        note.push(["set", system.currentTick, set, hunger.currentValue]);
        if (set !== "minecraft:" + bedrock) throw Error("${bot}" + i + " holds " + set + " instead of " + bedrock + ": " + JSON.stringify(note));
        const accepted = p.useItemInSlot(0);
        // A fixed window, as in Java: it is what the trial measures. Food completes within it (32 ticks or 1.6 s
        // of the custom item), and the bow, trident and spyglass are released at its end.
        await system.waitTicks(44);
        p.stopUsingItem();
        await system.waitTicks(2);
        const held = inventory.getItem(0)?.typeId ?? null;
        note.push(["end", system.currentTick, p.getComponent("minecraft:health")?.currentValue, hunger.currentValue, p.location]);
        const scores = ${JSON.stringify(objectives)}.map(n => session.state.scores.get(p.name, n) ?? 0);
        console.warn("CONSUME_TRIAL " + JSON.stringify({name, accepted, held, trace, scores, note}));
      } finally {
        byPlayer.delete(p.id);
        notes.delete(p.id);
        p.disconnect();
      }
    }
    const trials = ${JSON.stringify(bedrockTrials)};
    for (let i = 0; i < trials.length; i += 6) {
      // #1151: a trident or arrow thrown upward by an earlier batch falls back and a later player picks it up.
      for (const e of dim.getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
      await Promise.all(trials.slice(i, i + 6).map((t, j) => trial(t, i + j)));
    }
    console.warn("CONSUME_DONE");
  } catch (e) { console.warn("CONSUME_ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [init], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 consume_probe");
      bds.console("scriptevent probe:consume run");
      const line = await bds.waitForLog(l => /CONSUME_(DONE|ERROR)/.test(l), 90_000, "consumption probe");
      expect(line).not.toContain("CONSUME_ERROR");
      const actual = new Map(bds.log.flatMap(line => {
        const payload = line.split("CONSUME_TRIAL ")[1];
        if (!payload) return [];
        const result: {name: string; accepted: boolean; held: string | null; trace: [string, string, boolean][]; scores: number[]; note: unknown[]} = JSON.parse(payload);
        return [[result.name, result] as const];
      }));
      // The CI artifact in #1151 kept no trial records, so a failure carries all of them.
      try {
        expect(actual.size).toBe(bedrockTrials.length);
        expect(converted.report.diagnostics.map(({path, reason, error}) => [path, reason, error])).toEqual(expect.arrayContaining([
          ["data/consume/advancement/any.json", "advancement trigger approximated", expect.stringContaining("custom consumable")],
          ["data/consume/advancement/custom.json", "advancement trigger unsupported", expect.stringContaining("minecraft:stick")],
        ]));
        expect(expected.custom).toEqual(objectives.map(n => Number(n === "any" || n === "custom")));
        expect(actual.get("custom")!.held).toBe("minecraft:stick");
        expect(actual.get("custom")!.trace).toEqual([]);
        expect(actual.get("custom")!.scores).toEqual(objectives.map(() => 0));
        for (const {name} of trials.filter(t => t.name !== "custom")) {
          const result = actual.get(name)!;
          expect(result.accepted, name).toBe(true);
          expect(result.scores, name).toEqual(expected[name]);
        }
        expect(actual.get("bread")!.trace).toContainEqual(["complete", "minecraft:bread", false]);
        for (const [name, event] of Object.entries(nonConsumables)) {
          expect(actual.get(name)!.trace.map(([event]) => event), name).toEqual(["start", event]);
          expect(actual.get(name)!.scores, name).toEqual(objectives.map(() => 0));
        }
        for (const {name} of bedrockTrials.filter(t => !(t.name in nonConsumables) && t.name !== "custom")) {
          const result = actual.get(name)!;
          expect(result.trace, name).toContainEqual(["complete", "minecraft:" + name, expect.any(Boolean)]);
          expect(result.scores[0], name).toBe(1);
          expect(result.held, name).not.toBe("minecraft:" + name);
        }
      } catch (error) {
        if (error instanceof Error) error.message += "\nCONSUME_TRIAL records:\n" + [...actual.values()].map(r => JSON.stringify(r)).join("\n");
        throw error;
      }
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}, 180_000);
