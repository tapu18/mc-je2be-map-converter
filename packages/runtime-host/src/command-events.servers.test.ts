import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { CommandParser, readAdvancementDefinition, serializeCommandIR, toCommandIR, type CommandTreeNode, type MappingTables } from "@je2be/core";
import { writeInitPack } from "@je2be/converter";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const lines = (sources: string[]) => sources.map(source => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
});
/** Every reward takes its advancement back, so a change that is granted twice counts twice. */
const counted = (name: string) => [`advancement revoke @s only test:${name}`, `scoreboard players add #${name} t 1`];
const triggers = {items: {trigger: "minecraft:inventory_changed", conditions: {items: [{items: "minecraft:emerald"}]}},
  hurt: {trigger: "minecraft:player_hurt_entity"}, killed: {trigger: "minecraft:player_killed_entity"}, wounded: {trigger: "minecraft:entity_hurt_player"}};
const hit = "minecraft:player_attack by @a[limit=1]";
const functions = {
  give: ["give @a emerald"], replace: ["item replace entity @a hotbar.3 with emerald 5"],
  clear: ["clear @a emerald"], hurt: [`damage @e[type=cow,limit=1] 1 ${hit}`], slay: [`damage @e[type=cow,limit=1] 100 ${hit}`],
  credit: [`damage @e[type=cow,limit=1] 1 ${hit}`, "kill @e[type=cow]"], wound: ["damage @a[limit=1] 1 minecraft:cactus"],
  cost: ["give @a stick", "clear @a stick"],
};

/** [items, hurt, killed, wounded] of each case right after its commands, and some ticks later. */
const expected: Record<string, [now: number[], later: number[]]> = {
  give: [[1, 0, 0, 0], [1, 0, 0, 0]],
  replace: [[1, 0, 0, 0], [1, 0, 0, 0]],
  clear: [[0, 0, 0, 0], [0, 0, 0, 0]],
  hurt: [[0, 1, 0, 0], [0, 1, 0, 0]],
  slay: [[0, 1, 1, 0], [0, 1, 1, 0]],
  credit: [[0, 1, 1, 0], [0, 1, 1, 0]],
  wound: [[0, 0, 0, 1], [0, 0, 0, 1]],
  // Changes and hits that no command made, in the callback of one, still count when Bedrock reports them.
  mixedGive: [[1, 0, 0, 0], [3, 0, 0, 0]],
  mixedHurt: [[0, 1, 0, 0], [0, 2, 0, 0]],
};

it("grants what a command achieves once, and leaves other changes of the same tick to the after events (#1239)", async () => {
  const dir = mkdtempSync(join(paths.servers, "command-events-"));
  try {
    writeInitPack(dir, {objectives: [{objective: "t", scores: []}], items: (JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables).items,
      // These lines are the same in Bedrock.
      nativeCommands: ["give @a emerald", "clear @a emerald", "kill @e[type=cow]", "give @a stick", "clear @a stick"].map(line => [line, line] as [string, string]), datapacks: {schemaVersion: 1, packs: [{tags: {},
      functions: Object.fromEntries([...Object.entries(functions).map(([name, body]) => [`test:${name}`, lines(body)]),
        ...Object.keys(triggers).map(name => [`test:reward_${name}`, lines(counted(name))])]),
      advancements: Object.fromEntries(Object.entries(triggers).map(([name, criterion]) =>
        [`test:${name}`, readAdvancementDefinition({criteria: {a: criterion}, rewards: {function: `test:reward_${name}`}})!]))}]}});
    const pack = join(dir, "behavior_packs/je2be_init"), manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { EntityDamageCause, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
${layFloorSource}
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:events" || started) return; started = true;
 try {
  const dim = world.getDimension("overworld");
  while (!main.session || !dim.isChunkLoaded({x: 8, y: 80, z: 8})) await system.waitTicks(1);
  const session = main.session, {scores, advancements} = session.state;
  await layFloor(dim, "fill 0 79 0 18 79 14 stone");
  const call = name => {
   const id = "test:"+name;
   const result = session.execute({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
   if (result.status !== "executed" || !result.core.success && result.core.error !== "no result") throw Error(id+" "+JSON.stringify(result));
  };
  const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "EventProbe", GameMode.Survival);
  await system.waitTicks(5);
  const inventory = p.getComponent("minecraft:inventory").container;
  let base = [0, 0, 0, 0];
  const read = () => ["items", "hurt", "killed", "wounded"].map((name, i) => (scores.get("#"+name, "t") ?? 0) - base[i]);
  const cases = {
   ...Object.fromEntries(${JSON.stringify(Object.keys(functions).filter(name => name !== "cost"))}.map(name => [name, () => call(name)])),
   mixedGive: () => { inventory.setItem(5, new ItemStack("minecraft:emerald", 2)); call("give"); inventory.setItem(6, new ItemStack("minecraft:emerald", 3)); },
   mixedHurt: cows => { cows[1].applyDamage(1, {cause: EntityDamageCause.entityAttack, damagingEntity: p}); call("hurt"); },
  };
  const results = {};
  for (const [name, run] of Object.entries(cases)) {
   inventory.clearAll();
   if (name === "clear") inventory.setItem(0, new ItemStack("minecraft:emerald", 1));
   const cows = [10.5, 12.5].slice(0, name === "mixedHurt" ? 2 : 1).map(x => dim.spawnEntity("minecraft:cow", {x, y: 80, z: 8.5}));
   await system.waitTicks(12);
   base = [0, 0, 0, 0]; base = read();
   // The command hits the first cow of the selector.
   const first = session.state.host.entities().find(e => e.type === "minecraft:cow").id;
   run(cows.sort((a, b) => (b.id === first) - (a.id === first)));
   const now = read();
   await system.waitTicks(5);
   results[name] = [now, read()];
   for (const cow of dim.getEntities({type: "minecraft:cow"})) cow.remove();
  }
  // The cost of the comparison: the same commands with and without a listener for inventory_changed.
  const measure = async () => {
   const rounds = [];
   for (let round = 0; round < 15; round++) {
    const start = Date.now();
    for (let i = 0; i < 20; i++) call("cost");
    rounds.push((Date.now() - start) / 40);
    await system.waitTicks(2);
   }
   return rounds.sort((a, b) => a - b)[7];
  };
  const cost = {};
  for (const filled of [0, 30]) {
   inventory.clearAll();
   for (let i = 0; i < filled; i++) inventory.setItem(i, new ItemStack("minecraft:dirt", 1 + i));
   await system.waitTicks(2);
   cost["watched"+filled] = await measure();
   advancements.triggers.delete("inventory_changed");
   cost["unwatched"+filled] = await measure();
   advancements.triggers.add("inventory_changed");
  }
  console.warn("EVENTS_RESULT "+JSON.stringify({results, cost}));
 } catch(e) {console.warn("EVENTS_ERROR "+e+e.stack);}
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 events_probe");
      bds.console("scriptevent probe:events run");
      const line = await bds.waitForLog(l => /EVENTS_(RESULT|ERROR)/.test(l), 60_000, "command events");
      expect(line).not.toContain("EVENTS_ERROR");
      const {results, cost} = JSON.parse(line.split("EVENTS_RESULT ")[1]!) as {results: typeof expected; cost: Record<string, number>};
      console.log("ms per command " + JSON.stringify(cost));
      expect(results).toEqual(expected);
      expect(bds.log.filter(l => l.includes("[je2be]") && /stopped|failed/.test(l))).toEqual([]);
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 120_000);
