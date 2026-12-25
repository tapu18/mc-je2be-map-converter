import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { collectWarnings, convertWorld, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { withBot } from "../../../poc/tellraw-click/java-client.ts";

// #1485: which function of a tick first reads what using a stick, a death and leaving add to their criteria.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const bot = "OrderBot";
const criteria = {carrot: "minecraft.used:minecraft.carrot_on_a_stick", warped: "minecraft.used:minecraft.warped_fungus_on_a_stick",
  death: "deathCount", deaths: "minecraft.custom:minecraft.deaths", left: "minecraft.custom:minecraft.leave_game"};
const names = Object.keys(criteria);
/** Each reader appends the scores that changed since the last reader. */
const read = (phase: string) => names.flatMap(name => [
  `execute unless score ${bot} ${name} = ${bot} old_${name} run data modify storage probe:seen phases append value "${name}:${phase}"`,
  `scoreboard players operation ${bot} old_${name} = ${bot} ${name}`]);

type Trial = {
  /** What the test does from outside the functions. */
  act?: "carrot" | "warped" | "kill" | "wither" | "leave" | "power";
  /** The function that runs the command, and the command. */
  from?: "tick" | "sched" | "block"; command?: string;
};
const damage = `damage ${bot} 1000 minecraft:generic_kill`;
const trials: Record<string, Trial> = {
  carrot: {act: "carrot"},
  warped: {act: "warped"},
  kill: {act: "kill"},
  /** The world hurts the player, not a command. */
  wither: {act: "wither"},
  kill_tick: {from: "tick", command: `kill ${bot}`},
  kill_sched: {from: "sched", command: `kill ${bot}`},
  kill_block: {from: "block", command: `kill ${bot}`},
  damage_tick: {from: "tick", command: damage},
  damage_block: {from: "block", command: damage},
  /** Java deals the damage of the effect when the player ticks. */
  harm_tick: {from: "tick", command: `effect give ${bot} instant_damage 1 10`},
  /** The command block kills by itself, and the chain block after it calls a reader. */
  kill_chain: {act: "power"},
  leave: {act: "leave"},
};
const order = Object.keys(trials);
const dispatch = (from: Trial["from"]) => order.filter(name => trials[name]!.from === from)
  .map(name => `execute if score #act t matches ${order.indexOf(name) + 1} run function probe:act_${name}`);
const functions: Record<string, string[]> = {
  "probe:init": ["scoreboard objectives add t dummy", "scoreboard players set #act t 0", "data modify storage probe:seen phases set value []",
    ...Object.entries(criteria).flatMap(([name, criterion]) => [`scoreboard objectives add ${name} ${criterion}`, `scoreboard objectives add old_${name} dummy`,
      `scoreboard players set ${bot} ${name} 0`, `scoreboard players set ${bot} old_${name} 0`])],
  "probe:tick": [...read("tick"), "schedule function probe:sched 1t", ...dispatch("tick")],
  "probe:sched": [...read("schedule"), ...dispatch("sched")],
  "probe:block": [...read("block"), ...dispatch("block")],
  "probe:chain": read("chain"),
};
for (const [index, name] of order.entries()) {
  const {command} = trials[name]!;
  functions[`probe:arm_${name}`] = ["data modify storage probe:seen phases set value []", `scoreboard players set #act t ${command ? index + 1 : 0}`];
  if (command) functions[`probe:act_${name}`] = ["scoreboard players set #act t 0", command, ...read("next line")];
}
const datapack = {functions, functionTags: {"minecraft:tick": {values: ["probe:tick"]}}};
const stand = [7.5, -60, 2.5] as const, power = "10 -61 9";
type Traces = Record<string, string[]>;
const both = (phase: string) => [`death:${phase}`, `deaths:${phase}`];
const expected: Traces = {
  carrot: ["carrot:tick"], warped: ["warped:tick"], kill: both("tick"), wither: both("tick"),
  kill_tick: both("next line"), kill_sched: both("next line"), kill_block: both("next line"),
  damage_tick: both("next line"), damage_block: both("next line"), harm_tick: both("tick"),
  kill_chain: both("chain"), leave: ["left:tick"],
};

it("lets the same function as in Java read a used stick, a death and a leave first", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-score-order-"));
  try {
    const input = join(work, "java"), converted = join(work, "converted");
    const server = await startScenarioJava(datapack);
    const java: Traces = {};
    try {
      const run = (command: string) => server.exec(command);
      await loadScenarioDatapack(server, {functions}, []);
      await run("function probe:init");
      await run('setblock 14 -60 14 repeating_command_block{auto:1b,Command:"function probe:block"}');
      await run(`setblock 10 -60 9 command_block[facing=east]{Command:"kill ${bot}"}`);
      await run('setblock 11 -60 9 chain_command_block[facing=east]{auto:1b,Command:"function probe:chain"}');
      // The tick tag starts after the world is saved, in Java and in the copy to convert.
      await loadScenarioDatapack(server, datapack, []);
      await server.dump({});
      cpSync(server.worldDirectory, input, {recursive: true});
      await withBot(server, bot, undefined, async client => {
        for (const [name, {act}] of Object.entries(trials)) {
          await expect.poll(() => run(`data get entity ${bot} Health`), {timeout: 5000, message: name}).not.toContain(": 0.0f");
          await run(`tp ${bot} ${stand.join(" ")} 0 0`);
          await new Promise(resolve => setTimeout(resolve, 300));
          if (act === "carrot" || act === "warped") await run(`item replace entity ${bot} weapon.mainhand with ${criteria[act].split("minecraft.").at(-1)}`);
          if (act === "wither") await run(`attribute ${bot} max_health base set 1`);
          await run(`function probe:arm_${name}`);
          if (act === "carrot" || act === "warped") client.useItem();
          if (act === "kill") await run(`kill ${bot}`);
          if (act === "wither") await run(`effect give ${bot} wither 60 9`);
          if (act === "power") await run(`setblock ${power} redstone_block`);
          if (act === "leave") client.close();
          await new Promise(resolve => setTimeout(resolve, 1000));
          java[name] = ((await server.dump({storage: true})).storage!["probe:seen"] as {phases: string[]}).phases;
          if (act === "leave") continue;
          if (client.error) throw client.error;
          if (act !== "carrot" && act !== "warped") client.respawn();
          if (act === "wither") await run(`attribute ${bot} max_health base set 20`);
        }
      });
    } finally { await server.stop(); }
    console.log("JAVA " + JSON.stringify(java));
    expect(java).toEqual(expected);

    const report = convertWorld(input, converted, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    expect(collectWarnings(report).filter(({severity}) => severity !== "info")).toEqual([]);
    const pack = join(converted, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:order") return;
 try {
  const dim = world.getDimension("overworld");
  while (!main.session || !dim.isChunkLoaded({x: 14, y: -60, z: 14})) await system.waitTicks(1);
  const {session} = main, traces = {};
  const call = id => {
   const source = "function " + id;
   const result = session.execute({source, context: [], command: {name: "function", nodes: [{kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id, tag: false}}]}});
   if (result.status !== "executed" || !result.core.success && result.core.error !== "no result") throw Error(id + " " + JSON.stringify(result));
  };
  const at = {x: ${stand[0]}, y: ${stand[1]}, z: ${stand[2]}};
  const p = spawnSimulatedPlayer({dimension: dim, ...at}, "${bot}", GameMode.Survival);
  await system.waitTicks(20);
  const health = () => p.getComponent("minecraft:health");
  for (const [name, {act}] of ${JSON.stringify(Object.entries(trials))}) {
   for (let i = 0; i < 100 && !(health()?.currentValue > 0); i++) await system.waitTicks(1);
   p.teleport(at);
   await system.waitTicks(15);
   const stick = act === "carrot" ? "carrot_on_a_stick" : act === "warped" ? "warped_fungus_on_a_stick" : undefined;
   if (stick) p.getComponent("minecraft:inventory").container.setItem(0, new ItemStack(stick));
   if (act === "wither") health().setCurrentValue(1);
   call("probe:arm_" + name);
   if (stick) {
    // Right after the first stick, BDS refuses the second for some ticks.
    let used = false;
    for (let i = 0; i < 60 && !(used = p.useItemInSlot(0)); i++) await system.waitTicks(1);
    if (!used) throw Error("could not use " + stick);
   }
   if (act === "kill") p.kill();
   if (act === "wither") p.addEffect("wither", 1200, {amplifier: 9});
   if (act === "power") dim.runCommand("setblock ${power} redstone_block");
   if (act === "leave") p.disconnect();
   await system.waitTicks(20);
   traces[name] = session.state.storage.get("probe:seen").value.get("phases").value.map(tag => tag.value);
   if (act !== "leave" && !stick) p.respawn();
  }
  const scores = {};
  for (const name of ${JSON.stringify(names)}) scores[name] = [session.state.scores.get("${bot}", name), world.scoreboard.getObjective(name).getScore("${bot}")];
  console.warn("ORDER_RESULT " + JSON.stringify({traces, scores}));
 } catch (e) { console.warn("ORDER_ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({world: converted, betaApis: true, worldSettings: "preserve"});
    try {
      await bds.exec("tickingarea add 0 0 0 31 0 31 order_probe");
      bds.console("scriptevent probe:order run");
      const line = await bds.waitForLog(l => /ORDER_(RESULT|ERROR)/.test(l), 90_000, "score event order");
      expect(line).not.toContain("ORDER_ERROR");
      const actual = JSON.parse(line.split("ORDER_RESULT ")[1]!) as {traces: Traces; scores: Record<string, number[]>};
      console.log("BDS " + JSON.stringify(actual));
      expect(bds.log.filter(l => l.includes("[je2be]") && /stopped|failed/.test(l))).toEqual([]);
      expect(actual.traces).toEqual(java);
      // Every death counts once, in the runtime and on the Bedrock scoreboard.
      const died = order.filter(name => java[name]!.some(phase => phase.startsWith("death:"))).length;
      expect(actual.scores).toEqual({carrot: [1, 1], warped: [1, 1], death: [died, died], deaths: [died, died], left: [1, 1]});
    } finally { await bds.stop(); }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 300_000);
