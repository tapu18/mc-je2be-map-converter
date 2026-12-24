import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MappingLookup, parseSnbt, serializeStorage, type MappingTables, type NbtCompound } from "@je2be/core";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { writeInitPack, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { jsonLines, layFloorSource } from "../../bridge/src/poc-kit.ts";
import { startScenarioJava, loadScenarioDatapack } from "../../bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../bridge/src/scenario/run.ts";
import { itemArgument } from "../../bridge/src/scenario/runtime-host/advancement-conditions.ts";
import { anyBlockUseNames, itemUseDatapack, itemUseDiffs, itemUseNames, itemUseTrials } from "../../bridge/src/scenario/runtime-host/advancement-item-use.ts";

import blockUse from "../../core/src/features/advancement/block-use.java.json" with { type: "json" };
import { isUsableBlock } from "@je2be/core/host";

const bot = "UseAlice";
const golden = new URL("./advancement-item-use.java.json", import.meta.url);
const tables: MappingTables = JSON.parse(readFileSync(paths.mappings, "utf8"));
type Results = Record<string, string[]>;

it("tells the blocks Java uses themselves from the Bedrock ID (#897)", () => {
  const mappings = new MappingLookup(tables);
  const blocks = JSON.parse(readFileSync(paths.blocksReport, "utf8")) as Record<string, {states: {default?: boolean; properties?: Record<string, string>}[]}>;
  const used = new Set(Object.keys(blocks).filter(id => {
    const mapped = mappings.block(id, blocks[id]!.states.find(s => s.default)!.properties);
    return mapped.status === "mapped" && isUsableBlock(mapped.target.id);
  }));
  expect(blockUse.default_block_use.filter(id => !used.has(id))).toEqual([]);
  // The recording aimed past these, or they need another state or a hungry player. Iron doors raise no event on Bedrock.
  const unmeasured = /_(button|wall_sign)$|cake$|^minecraft:(jukebox|respawn_anchor|iron_door|iron_trapdoor)$/;
  expect([...used].filter(id => !blockUse.default_block_use.includes(id) && !unmeasured.test(id))).toEqual([]);
});

async function recordJava(): Promise<{results: Results; converted: ReturnType<typeof collectDatapacks>}> {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const java = await startScenarioJava(itemUseDatapack, undefined, JavaServer.startCarpet);
  try {
    const run = (command: string) => java.exec(command);
    const hold = (slot: string, {item, count = 1, damage, components}: {item: string; count?: number; damage?: number; components?: string}) =>
      run(`item replace entity ${bot} weapon.${slot} with ${damage ? `${item}[damage=${damage}]` : itemArgument({item, ...(components && {components})})} ${count}`);
    const results: Results = {};
    await run("tick freeze");
    await run("fill 0 79 0 20 79 20 stone");
    for (const n of itemUseNames) await run(`scoreboard objectives add ${n} dummy`);
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);
    await loadScenarioDatapack(java, itemUseDatapack, []);
    // Java ignores damage for the first 60 ticks after a player joins.
    await javaTicks(java, 61);
    for (const [name, {main, off, block, sneak, action}] of Object.entries(itemUseTrials)) {
      await run(`clear ${bot}`);
      await run("fill 7 80 9 9 82 11 air");
      await run(`tp ${bot} 8.5 80 8.5`);
      if (block) await run(`setblock 8 80 10 ${block}`);
      if (main) await hold("mainhand", main);
      if (off) await hold("offhand", off);
      if (action === "attack") await run("summon pig 8.5 80 10.5 {NoAI:1b}");
      await javaTicks(java, 20);
      await run(`advancement revoke ${bot} everything`);
      for (const n of itemUseNames) await run(`scoreboard players set ${bot} ${n} 0`);
      await run(`player ${bot} look at 8.5 ${action === "attack" ? 80.5 : 81} 10.5`);
      if (sneak) await run(`player ${bot} sneak`);
      if (action === "die") expect(await run(`damage ${bot} 100`), name).toMatch(/^Applied/);
      else if (action === "attack") await run(`player ${bot} attack once`);
      else if (action === "use") await run(`player ${bot} use once`);
      else if (action === "mine") await run(`player ${bot} attack continuous`);
      else if (action === "draw") {
        await run(`player ${bot} use continuous`);
        await javaTicks(java, 20);
        // Carpet releases the held use when the action stops.
        await run(`player ${bot} stop`);
      } else if (action === "cast") {
        await run(`player ${bot} use once`);
        // The bobber lands on the block; reeling it in from the ground wears the rod.
        await javaTicks(java, 20);
        await run(`player ${bot} use once`);
      } else await hold("mainhand", action.replace);
      await javaTicks(java, action === "mine" ? 20 : 3);
      if (action === "mine") await run(`player ${bot} stop`);
      if (sneak) await run(`player ${bot} unsneak`);
      const scores = (await java.dump({scores: true})).scores!;
      results[name] = itemUseNames.filter(n => scores.find(o => o.objective === n)?.scores.find(s => s.participant === bot)?.score === 1);
      await run(`effect clear ${bot}`);
      await run(`effect give ${bot} instant_health 1 10 true`);
      await run("kill @e[type=!player]");
    }
    return {results, converted: collectDatapacks(java.worldDirectory, {mappings: new MappingLookup(tables), blocksJson: paths.blocksReport})};
  } finally { await java.stop(); }
}

it("matches Java's totem, durability and block use triggers in BDS (#897)", async () => {
  const {results, converted} = await recordJava();
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, "{\n" + Object.entries(results).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n");
  expect(results).toEqual(JSON.parse(readFileSync(golden, "utf8")));
  // Every condition is seen both met and unmet.
  expect(itemUseNames.filter(n => !Object.values(results).some(r => r.includes(n)))).toEqual(anyBlockUseNames);
  expect(converted.report.diagnostics.filter(d => d.reason === "advancement trigger unsupported")).toEqual([]);
  expect(converted.report.diagnostics.filter(d => d.reason === "advancement trigger approximated").map(d => d.error!.slice(0, 18)))
    .toEqual(itemUseNames.filter(n => n.startsWith("wear_")).map(() => "test: only wear of"));

  const trials = JSON.stringify(Object.entries(itemUseTrials), (key, value: unknown) =>
    key === "components" ? serializeStorage(parseSnbt(value as string) as NbtCompound) : value);
  const dir = mkdtempSync(join(paths.servers, "advancement-item-use-"));
  try {
    writeInitPack(dir, {objectives: itemUseNames.map(objective => ({objective, scores: []})), datapacks: {schemaVersion: 1, packs: converted.packs}, items: tables.items});
    const pack = join(dir, "behavior_packs", "je2be_init");
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts", "probe.js"), `
import { GameMode, EntityDamageCause, EquipmentSlot, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session } from "./main.js";
${layFloorSource}
const names = ${JSON.stringify(itemUseNames)};
let started = false, count = 0, events = [], since = 0;
// The stack must stay referenced while its component is read.
const damageOf = stack => { const durability = stack?.getComponent("minecraft:durability"); return durability ? durability.damage : null; };
const record = (type, player, detail) => events.push({type, player: player.name, tick: system.currentTick - since, ...detail});
world.afterEvents.playerBreakBlock.subscribe(({player, brokenBlockPermutation}) => record("break", player, {block: brokenBlockPermutation.type.id}));
world.afterEvents.playerInventoryItemChange.subscribe(({player, slot, beforeItemStack, itemStack}) =>
  record("inventory", player, {slot, selected: player.selectedSlotIndex, before: damageOf(beforeItemStack), after: damageOf(itemStack)}));
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:uses" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld"), start = {x: 8.5, y: 80, z: 8.5}, target = {x: 8, y: 80, z: 10};
    while (!session || !dim.isChunkLoaded(start)) await system.waitTicks(1);
    await layFloor(dim, "fill 0 79 0 20 79 20 stone");
    const stackOf = ({item, count, damage, last, components}) => {
      const stack = new ItemStack("minecraft:" + item, count);
      if (components) stack.setDynamicProperty("je2be:item_components", components);
      const durability = stack.getComponent("minecraft:durability");
      if (damage) durability.damage = last ? durability.maxDurability - 1 : damage;
      return stack;
    };
    for (const [name, {main, off, block, sneak, action}] of ${trials}) {
      dim.runCommand("fill 7 80 9 9 82 11 air");
      if (block) dim.runCommand("setblock 8 80 10 " + block);
      // A new player per trial starts without advancements or scores.
      const p = spawnSimulatedPlayer({...start, dimension: dim}, "${bot}" + count++, GameMode.Survival);
      try {
        await system.waitTicks(3);
        const inventory = p.getComponent("minecraft:inventory").container;
        if (main) inventory.setItem(0, stackOf(main));
        if (off) p.getComponent("minecraft:equippable").setEquipment(EquipmentSlot.Offhand, stackOf(off));
        const pig = action === "attack" && dim.spawnEntity("minecraft:pig", {x: 8.5, y: 80, z: 10.5});
        await system.waitTicks(12);
        if (sneak) p.isSneaking = true;
        events = []; since = system.currentTick;
        let mined;
        if (action === "die") p.applyDamage(100, {cause: EntityDamageCause.none});
        else if (action === "attack") p.attackEntity(pig);
        else if (action === "use") p.useItemInSlotOnBlock(0, target, "Up", {x: 0.5, y: 1, z: 0.5});
        else if (action === "mine") {
          // Mining takes 9 ticks with the pickaxe, 39 in the air and 151 by hand (#1020).
          const held = inventory.getItem(p.selectedSlotIndex)?.typeId, onGround = p.isOnGround, started = p.breakBlock(target);
          while (dim.getBlock(target).typeId === "minecraft:" + block && system.currentTick - since < 200) await system.waitTicks(1);
          mined = {started, held, onGround, ticks: system.currentTick - since, block: dim.getBlock(target).typeId};
        } else if (action === "draw") {
          if (!p.useItemInSlot(0)) throw Error(name + ": draw rejected");
          // The charge of the bow is counted in ticks, as in Java above.
          await system.waitTicks(20);
          p.stopUsingItem();
        } else if (action === "cast") {
          if (!p.useItemInSlot(0)) throw Error(name + ": cast rejected");
          // The bobber lands within this window, as in Java above.
          await system.waitTicks(20);
          p.useItemInSlot(0);
        } else inventory.setItem(0, stackOf(action.replace));
        await system.waitTicks(4);
        if (mined) mined.damage = damageOf(inventory.getItem(0));
        console.warn("USE_TRIAL " + JSON.stringify({name, met: names.filter(n => session.state.scores.get(p.name, n) === 1), ...(mined && {mined}), events}));
      } finally { p.disconnect(); await system.waitTicks(2); }
      for (const e of dim.getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
    }
    console.warn("USE_DONE");
  } catch (e) { console.warn("USE_DONE ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 use_probe");
      bds.console("scriptevent probe:uses run");
      const done = await bds.waitForLog(l => l.includes("USE_DONE"), 120_000, "item use comparison");
      expect(done).not.toContain("ERROR");
      expect(bds.log.filter(l => l.includes("advancement event"))).toEqual([]);
      // any_block_use tests the used block and the held stack, whichever of the other two triggers the use is (estimated).
      const expected = Object.entries(results).map(([name, java]) => {
        const met = itemUseDiffs[name]?.met ?? java, used = met.includes("used_any") || met.includes("default_any");
        return [name, [...met, ...(used ? ["block_any"] : []), ...(used && itemUseTrials[name]!.block === "ender_chest" ? ["block_chest"] : []),
          ...(used && itemUseTrials[name]!.main?.item === "dirt" ? ["block_dirt"] : [])]];
      });
      const trials = jsonLines<{name: string; met: string[]; mined?: object; events: object[]}>(bds.log, "USE_TRIAL");
      // Shows whether an action did not start, did not finish, or was not detected (#1020).
      const observed = trials.map(({name, mined, events}) => `${name}: ${JSON.stringify({...mined, events})}`).join("\n");
      expect(Object.fromEntries(trials.map(({name, met}) => [name, met])), `Bedrock observations:\n${observed}`)
        .toEqual(Object.fromEntries(expected));
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 300_000);
