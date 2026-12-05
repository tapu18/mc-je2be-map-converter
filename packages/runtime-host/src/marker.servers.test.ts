import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { CommandParser, deserializeStorage, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { loadScenarios } from "../../bridge/src/scenario/load.ts";
import { buildConvertedWorld } from "../../bridge/src/scenario/run.ts";

it("preserves marker NBT and identities across initialization retry, restart and kill", async () => {
  const scenario = loadScenarios().find(s => s.id === "convert/marker")!;
  const {work, world: converted, report} = await buildConvertedWorld(scenario, []);
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const encode = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(parsed.error.message);
    return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
  };
  const commands = {
    spawn: `summon marker 24.25 -50 24.75 {UUID:[I;500,5,6,7],Tags:["persistent"],data:{long:9007199254740993L,short:12s,list:[1b,2b],text:"${"あ😀".repeat(9000)}"}}`,
    read: 'execute store result score read ok run data get entity @e[type=marker,tag=persistent,limit=1] data.short',
    update: 'data modify entity @e[type=marker,tag=persistent,limit=1] data.short set value 27s',
    tags: 'data modify entity @e[type=marker,tag=persistent,limit=1] Tags set value ["persistent","changed"]',
    kill: 'kill @e[type=marker,tag=persistent]',
    absent: 'execute unless entity @e[type=marker,tag=persistent]',
    respawn: 'summon marker 24.25 -50 24.75 {Tags:["persistent"],data:{short:4s}}',
  };
  const wire = Object.fromEntries(Object.entries(commands).map(([key, source]) => [key, encode(source)]));
  const pack = join(converted, "behavior_packs/je2be_init");
  writeFileSync(join(pack, "scripts/probe.js"), `
import {session, deserializeCommandIR} from "./main.js";
import {system, world} from "@minecraft/server";
const commands = ${JSON.stringify(wire)};
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:marker_probe") return;
  const {op, id} = JSON.parse(event.message);
  try {
    let result;
    if (op === "snapshot") result = world.getDimension("overworld").getEntities({type:"je2be:marker"}).map(entity => ({
      id:entity.id, tags:entity.getTags(), pos:entity.location,
      properties:Object.fromEntries(entity.getDynamicPropertyIds().map(key => [key, entity.getDynamicProperty(key)]))
    }));
    else if (op === "retry") {
      world.setDynamicProperty("je2be:initialized", undefined);
      world.setDynamicProperty("je2be:entity_progress", 0);
    } else {
      const decoded = deserializeCommandIR(commands[op]);
      if (!decoded.ok) throw Error(decoded.diagnostic);
      result = session.execute(decoded.document.ir).core;
    }
    console.warn("MARKER_PROBE " + JSON.stringify({id,result:result ?? null}));
  } catch (error) {console.warn("MARKER_PROBE " + JSON.stringify({id,error:String(error)}));}
});
`);
  const manifestPath = join(pack, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules[0].entry = "scripts/probe.js";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  let server: BedrockServer | undefined;
  let next = 0;
  const probe = async (op: string): Promise<any> => {
    const id = ++next;
    server!.console(`scriptevent je2be:marker_probe ${JSON.stringify({op,id})}`);
    const line = await server!.waitForLog(line => line.includes(`MARKER_PROBE {"id":${id},`), 30_000, op).catch(error => { throw Error(String(error) + "\n" + server!.log.join("\n")); });
    const response = JSON.parse(line.slice(line.indexOf("MARKER_PROBE ") + 13));
    expect(response.error, server!.log.join("\n")).toBeUndefined();
    return response.result;
  };
  const data = (entity: any) => {
    const commit = JSON.parse(entity.properties["je2be:marker_nbt"]);
    const text = Array.from({length:commit.chunks}, (_,i) => entity.properties[`je2be:marker:${commit.generation}:${i}`]).join("");
    return deserializeStorage(text).value.get("data");
  };
  try {
    expect(report.entities.skipped).toEqual([]);
    expect(report.entities.scheduled).toBe(2);
    server = await BedrockServer.start({world:converted, worldSettings:"preserve"});
    await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "initialize");
    const before = await probe("snapshot");
    expect(before).toHaveLength(2);
    expect(before.find((e: any) => e.tags.includes("saved")).properties["je2be:java_uuid"]).toBe("000001f4-0000-0002-0000-000300000004");
    await probe("retry");
    server = await server.restart();
    await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "retry initialization");
    expect((await probe("snapshot")).map((e: any) => e.id).sort()).toEqual(before.map((e: any) => e.id).sort());
    for (const op of ["spawn","read","update","tags"]) expect(await probe(op)).toMatchObject({success:true});
    expect(await probe("spawn")).toMatchObject({success:false});
    expect(await probe("snapshot")).toHaveLength(3);
    const spawned = (await probe("snapshot")).find((e: any) => e.tags.includes("persistent"));
    expect(data(spawned)).toMatchObject({type:"compound",value:new Map([
      ["long", {type:"long",value:9007199254740993n}], ["short",{type:"short",value:27}],
      ["list",{type:"list",elementType:"byte",value:[{type:"byte",value:1},{type:"byte",value:2}]}],
      ["text",{type:"string",value:"あ😀".repeat(9000)}],
    ])});
    server = await server.restart();
    await server.request("ping");
    await expect.poll(async () => (await probe("snapshot")).length, {timeout:30_000}).toBe(3);
    const restored = (await probe("snapshot")).find((e: any) => e.tags.includes("persistent"));
    expect(restored).toEqual(spawned);
    expect(await probe("kill")).toMatchObject({success:true});
    expect(await probe("absent")).toMatchObject({success:true});
    expect(await probe("respawn")).toMatchObject({success:true});
    const fresh = (await probe("snapshot")).find((e: any) => e.tags.includes("persistent"));
    expect(fresh.properties["je2be:java_uuid"]).not.toBe(spawned.properties["je2be:java_uuid"]);
    expect(data(fresh)).toEqual({type:"compound",value:new Map([["short",{type:"short",value:4}]])});
    expect(fresh.tags).toEqual(["persistent"]);
    server = await server.restart();
    await server.request("ping");
    await expect.poll(async () => (await probe("snapshot")).length, {timeout:30_000}).toBe(3);
    const afterKill = await probe("snapshot");
    expect(afterKill.some((e: any) => e.id === spawned.id)).toBe(false);
    expect(afterKill.find((e: any) => e.id === fresh.id)).toEqual(fresh);
  } finally { await server?.stop(); rmSync(work,{recursive:true,force:true}); }
});
