import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths, rewriteResources } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { readNbt, type NbtTag } from "@je2be/core";
import { writeInitPack, loadRewriteContext, setupJavaGrammar, javaGrammarSources, fixedJavaVersion } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { startScenarioJava, loadScenarioDatapack } from "../../bridge/src/scenario/datapack.ts";
import { ClickClient } from "../../../poc/tellraw-click/java-client.ts";
import { clickBot as bot, clickDatapack, clickOffers } from "../../bridge/src/scenario/runtime-host/click.ts";

function offlineProfile(name: string) {
  const bytes = createHash("md5").update("OfflinePlayer:" + name).digest();
  bytes[6] = (bytes[6]! & 15) | 48; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return {name, uuid: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-")};
}
function receivedCommands(message: Buffer): string[] {
  if (message[0] !== 10) return [];
  const commands: string[] = [];
  const walk = (tag: NbtTag): void => {
    if (tag.type === "list") tag.value.forEach(walk);
    if (tag.type !== "compound") return;
    const event = tag.value.get("click_event");
    const command = event?.type === "compound" ? event.value.get("command") : undefined;
    if (command?.type === "string") commands.push(command.value);
    for (const [key, value] of tag.value) if (key !== "click_event") walk(value);
  };
  walk(readNbt(Buffer.concat([message.subarray(0, 1), Buffer.alloc(2), message.subarray(1, -1)]), "java").tag);
  return commands;
}

it("matches Java client choices, trigger consumption, OP checks and current player context through BDS form responses", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const rewrite = loadRewriteContext(resources, "snbt");
  const java = await startScenarioJava(clickDatapack);
  const whitelist = join(dirname(java.worldDirectory), "whitelist.json");
  const previous = existsSync(whitelist) ? readFileSync(whitelist, "utf8") : undefined;
  const observations: unknown[] = [];
  let converted: ReturnType<typeof collectDatapacks>;
  try {
    const run = (command: string) => java.exec(command);
    writeFileSync(whitelist, JSON.stringify([...JSON.parse(previous ?? "[]"), offlineProfile(bot)]));
    await run("whitelist reload"); await run("whitelist on");
    await run("fill 5 79 5 18 79 12 stone");
    await run("scoreboard objectives add clicked dummy");
    await run("scoreboard objectives add choice trigger");
    await loadScenarioDatapack(java, clickDatapack, []);
    const client = ClickClient.connect(bot);
    try {
      await expect.poll(() => {
        if (client.error) throw client.error;
        return run(`execute if entity ${bot}`);
      }, {timeout: 15_000}).toContain("Test passed");
      await run(`tp ${bot} 8.5 80 8.5`); await run(`tag ${bot} add click_recipient`);
      await run(`scoreboard players set ${bot} clicked 0`);
      await run(`scoreboard players enable ${bot} choice`);
      const snapshot = async () => {
        const scores = (await java.dump({scores: true})).scores!;
        const score = (id: string) => scores.find(o => o.objective === id)?.scores.find(s => s.participant === bot)?.score ?? 0;
        observations.push([score("choice"), score("clicked"), scores.find(o => o.objective === "clicked")?.scores.find(s => s.participant === "#offers")?.score ?? 0, (await run("execute if block 13 80 8 gold_block")).includes("Test passed"), (await run("execute if block 13 80 8 diamond_block")).includes("Test passed")]);
      };
      const click = async (id: keyof typeof clickOffers, response: string, {move = false, choices = [clickOffers[id]]} = {}) => {
        const from = client.messages.length;
        await run(`function probe:offer_${id}`);
        await expect.poll(() => client.messages.slice(from).flatMap(receivedCommands)).toEqual(choices);
        if (move) await run(`tp ${bot} 12.5 80 8.5`);
        client.command(clickOffers[id].slice(1));
        await expect.poll(() => client.messages.slice(from).map(m => m.toString("utf8")), {timeout: 10_000})
          .toEqual(expect.arrayContaining([expect.stringContaining(response)]));
        await snapshot();
      };
      await click("trigger", "commands.trigger.add.success");
      await click("trigger", "commands.trigger.failed.unprimed");
      await click("function", "command.unknown.command");
      await run(`scoreboard players enable ${bot} choice`);
      expect((await java.dump({scores:true})).scores!.find(o => o.objective === "choice")?.enabled).toEqual([bot]);
      await click("wrapped", "command.unknown.command");
      await run(`op ${bot}`);
      await click("function", "commands.function.scheduled.single", {move: true});
      await click("block", "commands.setblock.success");
      await click("wrapped", "commands.trigger.add.success");
      await click("more", "commands.function.scheduled.single", {choices: [clickOffers.less, clickOffers.more]});
      await click("less", "commands.function.scheduled.single", {choices: [clickOffers.less]});
      // Save and compile the same source pack, with the production mappings and text compiler.
      converted = collectDatapacks(java.worldDirectory, {mappings: rewrite.mappings, blocksJson: resources.blocksJson});
      expect(converted.report.diagnostics).toEqual([]);
    } finally { await run(`deop ${bot}`); client.close(); }
  } finally {
    if (previous === undefined) rmSync(whitelist, {force: true}); else writeFileSync(whitelist, previous);
    await java.stop();
  }
  const golden = new URL("./click-forms.java.json", import.meta.url);
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, JSON.stringify({observations}, null, 2) + "\n");
  expect({observations}).toEqual(JSON.parse(readFileSync(golden, "utf8")));

  const dir = mkdtempSync(join(paths.servers, "click-forms-"));
  try {
    writeInitPack(dir, {datapacks: {schemaVersion: 1, packs: converted!.packs}, nativeCommands: converted!.nativeCommands});
    const pack = join(dir, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { CommandPermissionLevel, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { ActionFormData } from "@minecraft/server-ui";
import { RuntimeSession, RuntimeState, deserializeCommandIR } from "./main.js";
import { datapacks } from "./datapacks.js";
import { nativeCommands } from "./data.js";
${layFloorSource}
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:click" || started) return; started = true;
 try {
  const dim = world.getDimension("overworld");
  await layFloor(dim, "fill 5 79 5 18 79 12 stone");
  const p = spawnSimulatedPlayer({dimension: dim, x:8.5,y:80,z:8.5}, "${bot}", GameMode.Survival);
  p.addTag("click_recipient"); p.commandPermissionLevel = CommandPermissionLevel.Any;
  const outsider = spawnSimulatedPlayer({dimension: dim, x:10.5,y:80,z:8.5}, "OtherProbe", GameMode.Survival);
  const state = new RuntimeState(), native = new Map(nativeCommands), responses = [];
  let formCalls = 0, reply, offered; const menus = [];
  const runtime = new RuntimeSession(state, source => native.has(source) ? {command:native.get(source), completion:"synchronous"} : undefined,
   {clickForm: (player, choices) => { if (player.id !== p.id) throw Error("wrong recipient"); formCalls++; offered = choices.map(choice => choice.label); return new Promise(resolve => {reply = resolve;}); }});
  for (const pack of datapacks.packs) for (const [id, lines] of Object.entries(pack.functions)) state.functions.set(id, lines.map(line => {
    const r = deserializeCommandIR(line); if (!r.ok) throw Error(r.diagnostic); return r.document.ir;
  }));
  dim.runCommand("scoreboard objectives add clicked dummy");
  dim.runCommand("scoreboard objectives add choice dummy");
  dim.runCommand("scoreboard players set @a clicked 0");
  dim.runCommand("scoreboard players set @a choice 0");
  state.scores.addObjective("clicked"); state.scores.set(p.name,"clicked",0); state.scores.set(outsider.name,"clicked",0);
  state.scores.addObjective("choice","trigger"); state.scores.set(p.name,"choice",0); state.scores.setTriggerEnabled(p.name,"choice",true);
  const snapshot = () => responses.push([state.scores.get(p.name,"choice"),state.scores.get(p.name,"clicked"),state.scores.get("#offers","clicked"),dim.getBlock({x:13,y:80,z:8}).typeId === "minecraft:gold_block",dim.getBlock({x:13,y:80,z:8}).typeId === "minecraft:diamond_block"]);
  const call = id => ({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",parser:"minecraft:function",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
  const offer = id => { reply = undefined; const result = runtime.execute(call("probe:offer_"+id)); if (!reply || result.status !== "executed" || !(result.core.success || result.core.error === "no result")) throw Error("offer failed "+JSON.stringify(result)); };
  const choose = async (id, move=false, selection=0) => {offer(id); if(move) p.teleport({x:12.5,y:80,z:8.5}); reply({canceled:false,selection}); await system.waitTicks(2); snapshot();};
  await choose("trigger"); await choose("trigger"); await choose("function");
  state.scores.setTriggerEnabled(p.name,"choice",true);
  await choose("wrapped");
  p.commandPermissionLevel = CommandPermissionLevel.GameDirectors;
  await choose("function",true); await choose("block"); await choose("wrapped");
  await choose("more",false,1); menus.push(offered); await choose("less"); menus.push(offered);
  // Cancelled, out-of-range, stale and disconnected form responses cannot run a command.
  const before = state.scores.get(p.name,"clicked");
  offer("function"); reply({canceled:true}); await system.waitTicks(1);
  offer("function"); reply({canceled:false,selection:99}); await system.waitTicks(1);
  offer("function"); const stale = reply; offer("trigger"); stale({canceled:false,selection:0}); reply({canceled:true}); await system.waitTicks(1);
  if(state.scores.get(p.name,"clicked") !== before || state.scores.get(outsider.name,"clicked") !== 0) throw Error("invalid response ran");
  // Real API show is exercised on GameTest too; its lack of UI input is recorded separately from injected responses.
  const actualForm = new ActionFormData().title("click probe").button("choose");
  actualForm.show(p).then(() => {}, () => {});
  console.warn("CLICK_RESULT "+JSON.stringify({observations:responses, formCalls, menus}));
 } catch(e) {console.warn("CLICK_ERROR "+e+e.stack);}
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 click_probe");
      bds.console("scriptevent probe:click run");
      const line = await bds.waitForLog(l => /CLICK_(RESULT|ERROR)/.test(l), 30_000, "click form comparison");
      expect(line).not.toContain("CLICK_ERROR");
      const result = JSON.parse(line.split("CLICK_RESULT ")[1]!);
      expect(result.observations).toEqual(observations);
      expect(result.formCalls).toBe(13);
      expect(result.menus).toEqual([["< ", " >"], ["< "]]);
    } finally {await bds.stop();}
  } finally {rmSync(dir, {recursive:true, force:true});}
}, 150_000);
