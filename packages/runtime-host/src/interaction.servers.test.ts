import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { CommandParser, deserializeStorage, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { loadScenarios } from "../../bridge/src/scenario/load.ts";
import { javaTicks, buildConvertedWorld } from "../../bridge/src/scenario/run.ts";

it("delivers attributed clicks for placed and summoned interactions, with removal, range controls and persistence", async () => {
  const scenario = loadScenarios().find(s => s.id === "convert/interaction")!;
  const {work, world: converted, report} = await buildConvertedWorld(scenario, []);
  expect(report.datapacks.diagnostics).toEqual([]);
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const encode = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(parsed.error.message);
    return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
  };
  const commands: Record<string, string> = {
    revoke: "advancement revoke @a only probe:click",
    spawn: 'summon interaction 20.5 -50 20.5 {Tags:["summoned"],width:0.5f,height:0.5f}',
    change: 'data modify entity @e[type=interaction,tag=summoned,limit=1] width set value 2.5f',
    restoreSize: 'data modify entity @e[type=interaction,tag=summoned,limit=1] width set value 0.5f',
    unknownSize: 'data modify entity @e[type=interaction,tag=summoned,limit=1] width set value 3.14159f',
    removeSaved: 'data remove entity @e[type=interaction,tag=saved,limit=1] interaction',
    outside: 'execute positioned 100 -50 100 if entity @e[type=interaction,distance=..2,nbt={interaction:{}}] run scoreboard players add outside ok 1',
    wrong: 'execute if entity @e[type=interaction,tag=other,nbt={interaction:{}}] run scoreboard players add wrong ok 1',
    other: 'summon interaction 24.5 -50 24.5 {Tags:["other"]}',
  };
  for (const tag of ["saved", "summoned"]) {
    const target = `@e[type=interaction,tag=${tag},limit=1]`;
    commands[`watch_${tag}`] = `execute if entity @e[type=interaction,tag=${tag},nbt={interaction:{player:[I;201,-202,203,-204]}}] if data entity ${target} interaction.timestamp run scoreboard players add ${tag} ok 1`;
    commands[`remove_${tag}`] = `data remove entity ${target} interaction`;
    commands[`attack_${tag}`] = `execute if entity @e[type=interaction,tag=${tag},nbt={attack:{player:[I;201,-202,203,-204]}}] if data entity ${target} attack.timestamp run scoreboard players add attack_${tag} ok 1`;
  }
  const wire = Object.fromEntries(Object.entries(commands).map(([key, source]) => [key, encode(source)]));
  const pack = join(converted, "behavior_packs/je2be_init");
  writeFileSync(join(pack, "scripts/probe.js"), `
import {session, deserializeCommandIR, dispatchEntityInteraction} from "./main.js";
import {system, world, GameMode} from "@minecraft/server";
import {spawnSimulatedPlayer, LookDuration} from "@minecraft/server-gametest";
${layFloorSource}
const commands = ${JSON.stringify(wire)};
let dimension;
const target = tag => dimension.getEntities({type:"je2be:interaction",tags:[tag]})[0];
const run = op => {
  const decoded = deserializeCommandIR(commands[op]);
  if (!decoded.ok) throw Error(decoded.diagnostic);
  return session.execute(decoded.document.ir).core;
};
const inspect = e => ({id:e.id, tags:e.getTags(), uuid:e.getDynamicProperty("je2be:java_uuid"), nbt:e.getDynamicProperty("je2be:interaction_nbt")});
const rays = e => {
  const {x,y,z} = e.location;
  return [0,0.9,1.5].map(dx => dimension.getEntitiesFromRay({x:x+dx,y:y+0.3,z:z-2},{x:0,y:0,z:1},{maxDistance:3}).some(hit => hit.entity.id === e.id));
};
let events = [];
world.afterEvents.playerInteractWithEntity.subscribe(e => events.push({player:e.player.id,target:e.target.id}));
system.afterEvents.scriptEventReceive.subscribe(async event => {
  if (event.id !== "je2be:interaction_probe") return;
  const {op,id} = JSON.parse(event.message);
  dimension = world.getDimension("overworld");
  try {
    let result;
    if (op === "snapshot") result = dimension.getEntities({type:"je2be:interaction"}).map(inspect);
    else if (op === "retry") {
      world.setDynamicProperty("je2be:initialized", undefined);
      world.setDynamicProperty("je2be:entity_progress", 0);
    } else if (op === "clicks") {
      await layFloor(dimension, "fill 8 -51 8 26 -51 26 stone");
      const bot = spawnSimulatedPlayer({x:12.5,y:-50,z:10.5,dimension},"InteractionBot",GameMode.Survival);
      bot.setDynamicProperty("je2be:java_uuid","000000c9-ffff-ff36-0000-00cbffffff34");
      result = [];
      try {
        await system.waitTicks(5);
        for (const tag of ["saved","summoned"]) {
          const e = target(tag), {x,y,z} = e.location;
          bot.teleport({x,y,z:z-2});
          bot.lookAtLocation({x,y:y+0.3,z},LookDuration.Continuous);
          await system.waitTicks(12);
          events = [];
          const accepted = bot.interactWithEntity(e);
          await system.waitTicks(3);
          const realRightEvents = events.length;
          // #490: GameTest omits the attributed right-click notification. Exercise the production
          // commit function separately, without claiming this injection verifies normal-client delivery.
          dispatchEntityInteraction(session,bot,e);
          const rewarded = world.scoreboard.getObjective("ok").getScore("rewarded");
          run("revoke");
          const first = run("watch_"+tag);
          const outside = run("outside"), wrong = run("wrong");
          const remove = run("remove_"+tag), second = run("watch_"+tag);
          const attacked = bot.attackEntity(e);
          await system.waitTicks(3);
          const attack = run("attack_"+tag);
          result.push({tag,count:world.scoreboard.getObjective("ok").getScore(tag),rewarded,accepted,realRightEvents,first,remove,second,outside,wrong,attacked,attack,
            health:e.getComponent("minecraft:health").currentValue,rays:rays(e),state:inspect(e)});
        }
      } finally {bot.disconnect();}
    } else if (op === "rays") result = rays(target("summoned"));
    else result = run(op);
    console.warn("INTERACTION_PROBE " + JSON.stringify({id,result:result ?? null}));
  } catch(error) {console.warn("INTERACTION_PROBE " + JSON.stringify({id,error:String(error)}));}
});
`);
  const manifestPath = join(pack, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules[0].entry = "scripts/probe.js";
  manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
  writeFileSync(manifestPath, JSON.stringify(manifest));
  let server: BedrockServer | undefined;
  let next = 0;
  const probe = async (op: string): Promise<any> => {
    const id = ++next;
    server!.console(`scriptevent je2be:interaction_probe ${JSON.stringify({op,id})}`);
    const line = await server!.waitForLog(line => line.includes(`INTERACTION_PROBE {"id":${id},`), 30_000, op).catch(error => { throw Error(String(error) + "\n" + server!.log.join("\n")); });
    const response = JSON.parse(line.slice(line.indexOf("INTERACTION_PROBE ") + 18));
    expect(response.error, server!.log.join("\n")).toBeUndefined();
    return response.result;
  };
  try {
    expect(report.entities.skipped).toEqual([]);
    expect(report.entities.scheduled).toBe(1);
    expect(report.entities.fields).toContainEqual(expect.objectContaining({field: "response", reason: expect.stringContaining("未検証")}));
    server = await BedrockServer.start({world:converted, worldSettings:"preserve", betaApis:true});
    await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "initialize");
    expect(await probe("removeSaved")).toMatchObject({success:true});
    expect(await probe("spawn")).toMatchObject({success:true});
    expect(await probe("other")).toMatchObject({success:true});
    expect(await probe("rays")).toEqual([true,false,false]);
    expect(await probe("change")).toMatchObject({success:true});
    expect(await probe("rays")).toEqual([true,true,false]);
    expect(await probe("restoreSize")).toMatchObject({success:true});
    expect(await probe("rays")).toEqual([true,false,false]);
    expect(await probe("unknownSize")).toMatchObject({success:false});
    const clicks = await probe("clicks");
    for (const click of clicks) expect(click).toMatchObject({accepted:true,realRightEvents:0,first:{success:true},remove:{success:true},second:{success:false},outside:{success:false},wrong:{success:false},attacked:true,attack:{success:true},health:20});
    expect(clicks.map((c: any) => c.rewarded)).toEqual([1,2]);
    const golden = JSON.parse(readFileSync(new URL("./interaction-clicks.java.json", import.meta.url), "utf8"));
    expect(clicks.map((c: any) => ({tag:c.tag,count:c.count,first:c.first.success,second:c.second.success,outside:c.outside.success,wrong:c.wrong.success,attack:c.attack.success}))).toEqual(golden.observations);
    for (const click of clicks) {
      const attack = deserializeStorage(click.state.nbt).value.get("attack");
      expect(attack).toMatchObject({type:"compound",value:new Map([["player",{type:"intArray",value:Int32Array.from([201,-202,203,-204])}],["timestamp",{type:"long",value:expect.any(BigInt)}]])});
    }
    const before = await probe("snapshot");
    expect(before.find((e: any) => e.tags.includes("saved")).uuid).toBe("000001eb-0000-0002-0000-000300000004");
    await probe("retry");
    server = await server.restart();
    await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "retry initialization");
    expect((await probe("snapshot")).sort((a: any,b: any) => a.id.localeCompare(b.id))).toEqual(before.sort((a: any,b: any) => a.id.localeCompare(b.id)));
  } finally { await server?.stop(); rmSync(work,{recursive:true,force:true}); }
});


it("records Java right/left click watchers with deletion, wrong target and range controls", async () => {
  const java = await JavaServer.startCarpet();
  const observations = [];
  try {
    await java.exec("tick freeze");
    await java.exec("fill 8 79 8 26 79 26 stone");
    await java.exec("scoreboard objectives add ok dummy");
    await java.spawnFakePlayer("InteractionBot", [12.5,80,10.5]);
    const uuid = (await java.exec("data get entity InteractionBot UUID")).match(/\[I;[^\]]+\]/)?.[0];
    expect(uuid).toBeDefined();
    await java.exec('summon interaction 24.5 80 24.5 {Tags:["other"]}');
    for (const [tag,x,z,width,height] of [["saved",12.5,12.5,2.5,1.5],["summoned",20.5,20.5,0.5,0.5]] as const) {
      await java.exec(`summon interaction ${x} 80 ${z} {Tags:["${tag}"],width:${width}f,height:${height}f}`);
      await java.exec(`tp InteractionBot ${x} 80 ${z-2}`);
      await java.rightClickFakePlayer("InteractionBot", [x,80.3,z]);
      await javaTicks(java, 2);
      const target = `@e[type=interaction,tag=${tag},limit=1]`;
      const condition = `if entity @e[type=interaction,tag=${tag},nbt={interaction:{player:${uuid}}}] if data entity ${target} interaction.timestamp`;
      const first = (await java.exec(`execute ${condition} run scoreboard players add ${tag} ok 1`)).includes("Added");
      expect(await java.exec(`data get entity ${target} interaction.timestamp`)).toMatch(/: \d+L$/);
      const outside = (await java.exec('execute positioned 100 80 100 if entity @e[type=interaction,distance=..2,nbt={interaction:{}}]')).includes("Test passed");
      const wrong = (await java.exec('execute if entity @e[type=interaction,tag=other,nbt={interaction:{}}]')).includes("Test passed");
      expect(await java.exec(`data remove entity ${target} interaction`)).toContain("Modified entity data");
      const second = (await java.exec(`execute ${condition} run scoreboard players add ${tag} ok 1`)).includes("Added");
      await java.exec("player InteractionBot attack once");
      await javaTicks(java, 2);
      const attack = (await java.exec(`execute if entity @e[type=interaction,tag=${tag},nbt={attack:{player:${uuid}}}] if data entity ${target} attack.timestamp`)).includes("Test passed");
      const count = Number((await java.exec(`scoreboard players get ${tag} ok`)).match(/has (-?\d+)/)?.[1]);
      observations.push({tag,count,first,second,outside,wrong,attack});
    }
  } finally { await java.stop(); }
  expect(observations).toEqual(["saved","summoned"].map(tag => ({tag,count:1,first:true,second:false,outside:false,wrong:false,attack:true})));
  const path = new URL("./interaction-clicks.java.json", import.meta.url);
  if (process.env.JE2BE_RECORD === "1") writeFileSync(path, JSON.stringify({java:"26.3",observations},null,2)+"\n");
  else expect({java:"26.3",observations}).toEqual(JSON.parse(readFileSync(path,"utf8")));
});
