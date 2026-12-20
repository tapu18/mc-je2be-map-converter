import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { writeInitPack } from "../../converter/src/init-pack-writer.ts";
import { probe } from "../../bridge/src/runtime-probe.ts";

it("retains display identity and typed NBT across restart and reconstructs stable-API text primitives", async () => {
  const dir = mkdtempSync(join(paths.servers, "display-runtime-"));
  let bds: BedrockServer | undefined;
  try {
    writeInitPack(dir);
    const pack = join(dir, "behavior_packs", "je2be_init");
    const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat:"snbt"});
    const commands = Object.fromEntries([
      ['text', 'summon text_display 8 -50 8 {Tags:["text"],UUID:[I;461,2,3,4],text:"Probe",background:1073807104,view_range:2f,see_through:1b,transformation:{translation:[1f,2f,3f],scale:[2f,2f,2f]}}'],
      ['item', 'summon item_display 12 -50 8 {Tags:["item"],item:{id:"minecraft:diamond_sword",count:1,components:{"minecraft:custom_data":{probe:7s}}}}'],
      ['block', 'summon block_display 16 -50 8 {Tags:["block"],block_state:{id:"minecraft:oak_log",properties:{axis:"x"}}}'],
      ['duplicate', 'summon text_display 8 -50 8 {UUID:[I;461,2,3,4]}'],
      ['invalid', 'summon text_display 8 -50 8 {Tags:[""],text:"invalid"}'],
      ['write', 'data merge entity @e[type=text_display,limit=1] {text:{text:"Changed",color:"red"},background:-16776961,see_through:0b,transformation:{translation:[4f,5f,6f],scale:[3f,3f,3f]}}'],
      ['default', 'data modify entity @e[type=text_display,limit=1] default_background set value 1b'],
      ['kill', 'kill @e[type=text_display]'],
    ].map(([id, source]) => {
      const parsed = parser.parse(source!);
      if (!parsed.ok) throw Error(parsed.error.message);
      return [id, serializeCommandIR({grammarVersion:"26.3",textFormat:"snbt",ir:toCommandIR(source!,parsed.nodes)})];
    }));
    writeFileSync(join(pack,"scripts","probe.js"), `
import {session, deserializeCommandIR} from "./main.js";
import {system,world} from "@minecraft/server";
const commands = ${JSON.stringify(commands)};
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:probe") return;
  const req = JSON.parse(event.message);
  try {
    let result;
    if (req.op === "run") result = session.execute(deserializeCommandIR(commands[req.command]).document.ir).core;
    else if (req.op === "snapshot") result = world.getDimension("overworld").getEntities().filter(e => /^je2be:(text|item|block)_display$/.test(e.typeId)).map(e => ({
      id:e.id, type:e.typeId, uuid:e.getDynamicProperty("je2be:java_uuid"),nbt:e.getDynamicProperty("je2be:display_nbt")
    })).sort((a,b) => a.type.localeCompare(b.type));
    else if (req.op === "shapes") result = world.primitiveShapesManager.getShapes().map(s => ({text:s.text,location:s.location,attached:s.attachedTo?.id,background:s.backgroundColorOverride,scale:s.scale,depth:s.depthTest,range:s.maximumRenderDistance}));
    console.warn("JE2BE_PROBE " + JSON.stringify({id:req.id,ok:true,result}));
  } catch(error) { console.warn("JE2BE_PROBE " + JSON.stringify({id:req.id,ok:false,error:String(error)})); }
});`);
    const manifestPath = join(pack,"manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath,"utf8"));
    manifest.modules[0].entry = "scripts/probe.js";
    expect(manifest.dependencies[0].version).toBe("2.11.0");
    writeFileSync(manifestPath,JSON.stringify(manifest));
    bds = await BedrockServer.start({behaviorPacks:[pack], betaApis:false});
    await bds.waitForLog(l => l.includes("[je2be] initialized"),30_000,"runtime initialized");
    for (const command of ["text","item","block"]) expect(await probe(bds,"run",{command})).toEqual({success:true,result:1});
    const snapshot = await probe<any[]>(bds,"snapshot");
    expect(snapshot).toHaveLength(3);
    for (const kind of ["text_display", "item_display", "block_display"]) {
      expect(await bds.exec(`execute if entity @e[type=je2be:${kind}]`)).toMatchObject({ok:true,result:{successCount:1}});
    }
    expect(await probe(bds,"run",{command:"duplicate"})).toMatchObject({success:false,error:expect.stringContaining("UUID")});
    expect(await probe(bds,"run",{command:"invalid"})).toMatchObject({success:false});
    expect(await probe(bds,"snapshot")).toEqual(snapshot);
    const shapes = await probe<any[]>(bds,"shapes");
    expect(shapes).toHaveLength(1);
    expect(shapes[0]).toMatchObject({scale:2,depth:false,range:128,background:{red:0,green:1,blue:0}});
    expect(shapes[0].background.alpha).toBeCloseTo(64 / 255, 6);
    // Writes change the same shape instead of adding another (#890).
    expect(await probe(bds,"run",{command:"write"})).toMatchObject({success:true});
    const changed = await probe<any[]>(bds,"shapes");
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({location:{x:4,y:5,z:6},attached:shapes[0].attached,scale:3,depth:true,background:{red:0,green:0,blue:1,alpha:1}});
    expect(JSON.stringify(changed[0].text)).toContain("Changed");
    expect(await probe(bds,"run",{command:"default"})).toMatchObject({success:true});
    expect((await probe<any[]>(bds,"shapes"))[0].background).toBeUndefined();
    const written = {snapshot: await probe(bds,"snapshot"), shapes: await probe(bds,"shapes")};
    bds = await bds.restart();

    await expect.poll(() => probe(bds!,"snapshot"), {timeout:30_000}).toEqual(written.snapshot);
    await expect.poll(() => probe(bds!,"shapes"), {timeout:30_000}).toEqual(written.shapes);
    expect(await probe(bds,"run",{command:"kill"})).toEqual({success:true,result:1});
    await expect.poll(() => probe(bds!,"shapes"), {timeout:30_000}).toEqual([]);
  } finally { await bds?.stop(); rmSync(dir,{recursive:true,force:true}); }
});
