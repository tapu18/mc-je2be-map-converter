import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { buildMcstructure, commandBlock, loadDatapacks, RuntimeState, type MappingTables } from "@je2be/core";
import { collectDatapacks, fixedJavaVersion, javaGrammarSources, loadRewriteContext, setupJavaGrammar, writeInitPack } from "@je2be/converter";
import { compileRuntimeChain } from "../../converter/src/command-chains.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { orderBlock, orderBot as bot, orderDatapack, orderNames, orderPlayer, orderSign, orderTrials } from "../../bridge/src/scenario/runtime-host/event-order.ts";
import { withBot } from "../../../poc/tellraw-click/java-client.ts";

type Traces = Record<string, string[]>;
const golden = new URL("./event-order.java.json", import.meta.url);
/** Measured BDS traces of the trials that still differ from Java. */
const bedrock = new URL("./event-order.bedrock.json", import.meta.url);
const format = (traces: Traces) => "{\n" + Object.entries(traces).map(([name, events]) => `  ${JSON.stringify(name)}: ${JSON.stringify(events)}`).join(",\n") + "\n}\n";
const launched = (name: string) => `function probe:act_${name}`;

it("orders event rewards and sign clicks within a tick as Java does (#1134)", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const rewrite = loadRewriteContext(resources, "snbt");
  const java = await startScenarioJava(orderDatapack);
  const traces: Traces = {};
  let converted: ReturnType<typeof collectDatapacks>;
  try {
    const run = (command: string) => java.exec(command);
    await run("fill 0 79 0 18 79 14 stone");
    await run("scoreboard objectives add t dummy");
    await loadScenarioDatapack(java, orderDatapack, []);
    await withBot(java, bot, undefined, async client => {
      await run(`gamemode survival ${bot}`);
      await run(`tp ${bot} ${orderPlayer.join(" ")} 180 0`);
      for (const [name, {from, victim}] of Object.entries(orderTrials)) {
        await run(`clear ${bot}`);
        if (victim) await run('summon cow 10.5 80 8.5 {Tags:["victim"],NoAI:1b}');
        await new Promise(resolve => setTimeout(resolve, 400));
        await run(`function probe:arm_${name}`);
        if (from === "block") await run(`setblock ${orderBlock.join(" ")} command_block{auto:1b,Command:"${launched(name)}"}`);
        if (from === "sign") client.useItemOn(orderSign, 3);
        await new Promise(resolve => setTimeout(resolve, 400));
        if (client.error) throw client.error;
        const {storage} = await java.dump({storage: true});
        traces[name] = (storage!["probe:trace"] as {events: string[]}).events;
        await run("kill @e[type=cow]");
      }
    });
    converted = collectDatapacks(java.worldDirectory, {mappings: rewrite.mappings, blocksJson: resources.blocksJson});
  } finally { await java.stop(); }
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, format(traces));
  console.log("JAVA " + format(traces));
  expect(traces).toEqual(JSON.parse(readFileSync(golden, "utf8")));
  expect(converted.report.diagnostics.map(d => d.reason)).toEqual(["advancement trigger approximated", "advancement trigger approximated"]);

  const state = new RuntimeState();
  loadDatapacks(state, {schemaVersion: 1, packs: converted.packs});
  const block = orderNames.find(name => orderTrials[name]!.from === "block")!;
  const compiled = compileRuntimeChain([{command: launched(block), dimension: "minecraft:overworld", pos: [...orderBlock], kind: "impulse", facing: "south", auto: true, conditional: false, trackOutput: false}],
    rewrite, fixedJavaVersion, "snbt", state, new Map(converted.nativeCommands));
  if (!("chain" in compiled)) throw Error(compiled.reason);

  const dir = mkdtempSync(join(paths.servers, "event-order-"));
  try {
    writeInitPack(dir, {objectives: [{objective: "t", scores: []}], datapacks: {schemaVersion: 1, packs: converted.packs}, nativeCommands: converted.nativeCommands,
      items: (JSON.parse(readFileSync(paths.mappings, "utf8")) as MappingTables).items, chains: {"chain@0": compiled.chain}});
    const pack = join(dir, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    mkdirSync(join(pack, "structures/je2be"), {recursive: true});
    writeFileSync(join(pack, "structures/je2be/order.mcstructure"), buildMcstructure({size: [1, 1, 1], blocks: [
      commandBlock({pos: [0, 0, 0], kind: "impulse", facing: 3, alwaysActive: true, command: 'je2be:run "chain@0" ~ ~ ~ ^ ^ ^1 minecraft:overworld'}),
    ]}));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:order" || started) return; started = true;
 try {
  const dim = world.getDimension("overworld");
  while (!main.session || !dim.isChunkLoaded({x: 8, y: 80, z: 8})) await system.waitTicks(1);
  const session = main.session;
  dim.runCommand("fill 0 79 0 18 79 14 stone");
  const call = id => {
   const result = session.execute({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
   if (result.status !== "executed" || !result.core.success && result.core.error !== "no result") throw Error(id+" "+JSON.stringify(result));
  };
  const at = {x:${orderPlayer[0]}, y:${orderPlayer[1]}, z:${orderPlayer[2]}};
  const p = spawnSimulatedPlayer({dimension: dim, ...at}, "${bot}", GameMode.Survival);
  await system.waitTicks(5);
  p.teleport(at, {rotation: {x: 0, y: 180}});
  const traces = {};
  for (const [name, {from, victim}] of ${JSON.stringify(Object.entries(orderTrials))}) {
   p.getComponent("minecraft:inventory").container.clearAll();
   if (victim) dim.spawnEntity("minecraft:cow", {x: 10.5, y: 80, z: 8.5}).addTag("victim");
   await system.waitTicks(14);
   call("probe:arm_"+name);
   if (from === "block") dim.runCommand("structure load je2be:order ${orderBlock.join(" ")}");
   if (from === "sign") {
    await system.waitTicks(1);
    p.useItemOnBlock(new ItemStack("minecraft:stick"), {x:${orderSign[0]}, y:${orderSign[1]}, z:${orderSign[2]}}, Direction.South, {x:0.5, y:0.5, z:0.5});
   }
   await system.waitTicks(10);
   traces[name] = session.state.storage.get("probe:trace").value.get("events").value.map(tag => tag.value);
   const board = world.scoreboard.getObjective("t");
   for (const holder of ["#reward", "#left"]) if (board.getScore(holder) !== session.state.scores.get(holder, "t")) throw Error(name+": "+holder+" is not projected");
   for (const cow of dim.getEntities({type: "minecraft:cow"})) cow.remove();
  }
  console.warn("ORDER_RESULT "+JSON.stringify(traces));
 } catch(e) {console.warn("ORDER_ERROR "+e+e.stack);}
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 order_probe");
      bds.console("scriptevent probe:order run");
      const line = await bds.waitForLog(l => /ORDER_(RESULT|ERROR)/.test(l), 60_000, "event order comparison");
      expect(line).not.toContain("ORDER_ERROR");
      const actual = JSON.parse(line.split("ORDER_RESULT ")[1]!) as Traces;
      console.log("BDS " + format(actual));
      expect(bds.log.filter(l => l.includes("[je2be]") && /stopped|failed/.test(l))).toEqual([]);
      const differing = Object.fromEntries(Object.entries(actual).filter(([name, events]) => JSON.stringify(events) !== JSON.stringify(traces[name])));
      if (process.env.JE2BE_RECORD === "1") writeFileSync(bedrock, format(differing));
      expect(Object.keys(actual)).toEqual(orderNames);
      expect(differing).toEqual(JSON.parse(readFileSync(bedrock, "utf8")));
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 240_000);
