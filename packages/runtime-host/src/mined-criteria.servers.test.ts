import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { collectWarnings, convertWorld, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { withBot } from "../../../poc/tellraw-click/java-client.ts";

// #1425: minecraft.mined criteria of a converted world count what Java counts, and the functions of the next tick see it.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const bot = "MinedBot", y = -60;
/** Bedrock uses other IDs or shares one ID between Java blocks for most of these. */
const counted = ["tuff_bricks", "bricks", "snow", "snow_block", "oak_slab", "torch", "wall_torch", "iron_ore", "cauldron", "water_cauldron", "redstone_lamp"];
type Step = {block: string; hold?: string; mode?: "creative"; command?: string};
const steps: Step[] = [
  {block: "tuff_bricks", hold: "wooden_pickaxe"},
  {block: "tuff_bricks"},
  {block: "tuff_bricks", hold: "iron_shovel"},
  {block: "tuff_bricks", hold: "wooden_pickaxe", mode: "creative"},
  {block: "tuff_bricks", hold: "wooden_pickaxe", command: "setblock AT air destroy"},
  {block: "tuff_bricks", hold: "wooden_pickaxe", command: "fill AT AT air destroy"},
  // The same shape of another block, whose criterion nothing uses.
  {block: "tuff", hold: "wooden_pickaxe"},
  {block: "stone_bricks", hold: "wooden_pickaxe"},
  {block: "bricks", hold: "stone_pickaxe"},
  {block: "snow[layers=2]", hold: "iron_shovel"},
  {block: "snow[layers=2]"},
  {block: "snow_block", hold: "iron_shovel"},
  {block: "oak_slab[type=double]"},
  {block: "oak_slab[type=top]", hold: "iron_axe"},
  {block: "torch"},
  {block: "wall_torch[facing=south]"},
  {block: "iron_ore", hold: "wooden_pickaxe"},
  {block: "iron_ore", hold: "stone_pickaxe"},
  {block: "cauldron", hold: "wooden_pickaxe"},
  {block: "water_cauldron[level=3]", hold: "wooden_pickaxe"},
  {block: "redstone_lamp[lit=true]"},
  {block: "tuff_bricks", hold: "netherite_pickaxe"},
];
const at = (index: number) => [2 + 2 * (index % 6), y, 4 + 3 * Math.floor(index / 6)] as const;
const stand = [7.5, y, 2.5] as const;
const phase = (name: string) => `execute if score #seen t matches 0 as ${bot} unless score @s tuff_bricks = @s old run data modify storage probe:seen phases append value "${name}"`;
const datapack = {functions: {
  "probe:init": ["scoreboard objectives add t dummy", "scoreboard objectives add old dummy",
    ...counted.map(id => `scoreboard objectives add ${id} minecraft.mined:minecraft.${id}`), "data modify storage probe:seen phases set value []",
    "scoreboard players set #seen t 0", `scoreboard players set ${bot} tuff_bricks 5`, `scoreboard players set ${bot} old 5`],
  // Like the surveyed room: a check runs when the value differs from the end of the previous tick function.
  "probe:tick": [`execute as @a unless score @s tuff_bricks = @s old run scoreboard players add #checks t 1`,
    phase("tick"), "schedule function probe:sched 1t", `execute as @a run scoreboard players operation @s old = @s tuff_bricks`],
  "probe:sched": [phase("schedule")],
  "probe:block": [phase("block")],
  // Bedrock starts here, and Java before its first step.
  "probe:new": ["scoreboard objectives add late minecraft.mined:minecraft.tuff_bricks"],
}, functionTags: {"minecraft:tick": {values: ["probe:tick"]}}};
type Result = {scores: Record<string, number>[]; checks: number; phases: string[]};

it("counts mined blocks of a converted world as Java does", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-mined-"));
  try {
    const input = join(work, "java"), converted = join(work, "converted");
    const server = await startScenarioJava(datapack);
    let java: Result;
    try {
      const run = (command: string) => server.exec(command);
      await loadScenarioDatapack(server, {functions: datapack.functions}, []);
      await run("function probe:init");
      for (const [index, {block}] of steps.entries()) {
        const [x, , z] = at(index);
        if (block.startsWith("wall_torch")) await run(`setblock ${x} ${y} ${z - 1} stone`);
        if (block.startsWith("redstone_lamp")) await run(`setblock ${x} ${y - 1} ${z} redstone_block`);
        expect(await run(`setblock ${x} ${y} ${z} ${block}`)).toContain("Changed the block");
      }
      await run('setblock 14 -60 14 repeating_command_block{auto:1b,Command:"function probe:block"}');
      // The tick tag starts after the world is saved, in Java and in the copy to convert.
      await loadScenarioDatapack(server, datapack, []);
      await server.dump({});
      cpSync(server.worldDirectory, input, {recursive: true});
      java = await withBot(server, bot, undefined, async client => {
        await run("function probe:new");
        await run(`tp ${bot} ${stand.join(" ")} 0 0`);
        await run(`attribute ${bot} block_interaction_range base set 64`);
        await run(`attribute ${bot} block_break_speed base set 1024`);
        await run(`effect give ${bot} haste infinite 255 true`);
        await run("gamerule block_drops false");
        const scores: Record<string, number>[] = [];
        for (const [index, {block, hold, mode, command}] of steps.entries()) {
          const position = at(index), id = `minecraft:${block.replace(/\[.*/, "")}`;
          await run(`gamemode ${mode ?? "survival"} ${bot}`);
          await run(`item replace entity ${bot} weapon.mainhand with ${hold ?? "air"}`);
          expect(await run(`execute if block ${position.join(" ")} ${id}`), block).toContain("Test passed");
          if (command) await run(command.replaceAll("AT", position.join(" ")));
          else client.startDigging(position);
          await expect.poll(() => run(`execute if block ${position.join(" ")} ${id}`), {timeout: 5000}).toContain("Test failed");
          await new Promise(resolve => setTimeout(resolve, 200));
          const list = await run(`scoreboard players list ${bot}`);
          scores.push(Object.fromEntries([...counted, "late"].flatMap(name => {
            const value = new RegExp(`\\[${name}\\]: (-?\\d+)`).exec(list);
            return value ? [[name, Number(value[1])]] : [];
          })));
        }
        const saved = await server.dump({scores: true, storage: true});
        return {scores, checks: saved.scores!.find(o => o.objective === "t")!.scores.find(s => s.participant === "#checks")!.score,
          phases: (saved.storage!["probe:seen"] as {phases: string[]}).phases};
      });
    } finally { await server.stop(); }
    console.log("JAVA " + JSON.stringify(java));
    expect(java.scores.at(-1)).toEqual({tuff_bricks: 7, bricks: 1, snow: 1, snow_block: 1, oak_slab: 2, torch: 1, wall_torch: 1, iron_ore: 1, cauldron: 1, water_cauldron: 1, redstone_lamp: 1, late: 2});
    expect(java.checks).toBe(2);

    const report = convertWorld(input, converted, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    expect(collectWarnings(report).filter(({code}) => code.includes("CRITERION"))).toEqual([]);
    const pack = join(converted, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
const steps = ${JSON.stringify(steps.map((step, index) => ({...step, at: at(index)})))}, counted = ${JSON.stringify([...counted, "late"])}, bot = "${bot}";
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:mined") return;
 try {
  const dim = world.getDimension("overworld"), block = ([x, y, z]) => dim.getBlock({x, y, z});
  while (!main.session || !steps.every(({at}) => block(at))) await system.waitTicks(1);
  const {session} = main, scores = [];
  const source = "function probe:new";
  const added = session.execute({source, context: [], command: {name: "function", nodes: [{kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id: "probe:new", tag: false}}]}});
  if (added.status !== "executed" || !added.core.success && added.core.error !== "no result") throw Error(JSON.stringify(added));
  dim.runCommand("gamerule dotiledrops false");
  const p = spawnSimulatedPlayer({dimension: dim, x: ${stand[0]}, y: ${stand[1]}, z: ${stand[2]}}, bot, GameMode.Survival);
  await system.waitTicks(5);
  p.addEffect("haste", 20000000, {amplifier: 255, showParticles: false});
  for (const {block: name, hold, mode, command, at} of steps) {
   const [x, y, z] = at;
   p.setGameMode(mode ? GameMode.Creative : GameMode.Survival);
   // Within reach and beside the block.
   p.teleport({x: x + 0.5, y, z: z + 1.5}, {rotation: {x: 45, y: 180}});
   const slots = p.getComponent("minecraft:inventory").container;
   slots.setItem(p.selectedSlotIndex, hold ? new ItemStack("minecraft:" + hold) : undefined);
   await system.waitTicks(3);
   const type = block(at).typeId;
   if (type === "minecraft:air") throw Error(name + " is missing");
   if (command) dim.runCommand(command.replaceAll("AT", at.join(" ")));
   else if (!p.breakBlock({x, y, z})) throw Error("cannot break " + name);
   for (let i = 0; i < 400 && block(at).typeId === type; i++) await system.waitTicks(1);
   if (block(at).typeId === type) throw Error(name + " did not break");
   p.stopBreakingBlock();
   await system.waitTicks(4);
   scores.push(Object.fromEntries(counted.map(name => [name, session.state.scores.get(bot, name)]).filter(([, value]) => value !== undefined)));
  }
  const projected = Object.fromEntries(counted.map(name => [name, world.scoreboard.getObjective(name)?.getScore(p)]).filter(([, value]) => value !== undefined));
  const saved = main.restoreState({get: key => world.getDynamicProperty(key)}).scores;
  console.warn("MINED_RESULT " + JSON.stringify({projected, persisted: Object.fromEntries(counted.map(name => [name, saved.get(bot, name)])), criteria: counted.map(name => saved.eventCriteria.get(name)),
   result: {scores, checks: session.state.scores.get("#checks", "t"), phases: session.state.storage.get("probe:seen").value.get("phases").value.map(tag => tag.value)}}));
 } catch (e) { console.warn("MINED_ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({world: converted, betaApis: true, worldSettings: "preserve"});
    try {
      await bds.exec("tickingarea add 0 0 0 31 0 31 mined_probe");
      bds.console("scriptevent probe:mined run");
      const line = await bds.waitForLog(l => /MINED_(RESULT|ERROR)/.test(l), 90_000, "mined criteria");
      expect(line).not.toContain("MINED_ERROR");
      const actual = JSON.parse(line.split("MINED_RESULT ")[1]!) as {result: Result; projected: object; persisted: object; criteria: string[]};
      console.log("BDS " + JSON.stringify(actual.result));
      expect(actual.result).toEqual(java);
      expect(actual.projected).toEqual(java.scores.at(-1));
      expect(actual.persisted).toEqual(java.scores.at(-1));
      expect(actual.criteria).toEqual([...counted, "tuff_bricks"].map(name => `minecraft.mined:minecraft.${name}`));
    } finally { await bds.stop(); }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 300_000);
