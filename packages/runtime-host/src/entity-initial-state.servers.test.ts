import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { loadScenarios } from "../../bridge/src/scenario/load.ts";
import { buildConvertedWorld } from "../../bridge/src/scenario/run.ts";

it("applies real health on both initial-state routes and retains it after reopening", async () => {
  const scenario = loadScenarios().find(s => s.id === "datapack/entity-initial-state")!;
  const spawn = scenario.actions[0]!;
  if (!("run" in spawn)) throw Error("missing summon action");
  // Read the reference from a live Java server; never derive expected health from the input command.
  const java = await JavaServer.start();
  let expected: {tag: string; health: number}[];
  try {
    await java.exec("tick freeze");
    for (const command of scenario.setup) await java.exec(command);
    await java.exec(spawn.run);
    const dump = await java.dump({entities:true});
    expected = ["saved", "summoned"].map(tag => {
      const entity = dump.entities!.find(e => e.tags.includes(tag));
      expect(entity).toBeDefined();
      return {tag, health: (entity!.nbt as {Health: number}).Health};
    });
  } finally {await java.stop();}
  const {work, world: converted, report} = await buildConvertedWorld({...scenario, actions:[]}, []);
  let server: BedrockServer | undefined;
  try {
    // Only the damaged saved stand (Health:4f) reports the clamp; the #513 NoGravity stand keeps Java's full default health, which is left to BE (#665).
    expect(report.entities.fields).toEqual([expect.objectContaining({field:"Health", reason:expect.stringContaining("clamped")})]);
    const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat:"snbt"});
    const parsed = parser.parse(spawn.run);
    if (!parsed.ok) throw Error(parsed.error.message);
    const command = serializeCommandIR({grammarVersion:"26.3",textFormat:"snbt",ir:toCommandIR(spawn.run,parsed.nodes)});
    const pack = join(converted,"behavior_packs/je2be_init");
    writeFileSync(join(pack,"scripts/initial-probe.js"), `
import {session, deserializeCommandIR} from "./main.js";
import {system} from "@minecraft/server";
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:initial_probe") return;
  try {
    const decoded = deserializeCommandIR(${JSON.stringify(command)});
    const result = session.execute(decoded.document.ir).core;
    console.warn("INITIAL_PROBE " + JSON.stringify(result));
  } catch(error) {console.warn("INITIAL_PROBE " + JSON.stringify({error:String(error)}));}
});
`);
    const manifestPath = join(pack,"manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath,"utf8"));
    manifest.modules[0].entry = "scripts/initial-probe.js";
    writeFileSync(manifestPath,JSON.stringify(manifest));
    server = await BedrockServer.start({world:converted,worldSettings:"preserve"});
    await server.waitForLog(line => line.includes("[je2be] initialized"),30_000,"initialization");
    server.console("scriptevent je2be:initial_probe spawn");
    const line = await server.waitForLog(line => line.includes("INITIAL_PROBE "),30_000,"summon initial state");
    expect(JSON.parse(line.slice(line.indexOf("INITIAL_PROBE ") + 14)),server.log.join("\n")).toMatchObject({success:true,result:1});
    const observe = async () => {
      const response = await server!.request<{tags:string[];health:number;invisible:boolean}[]>("entities",{components:true});
      expect(response.ok,response.error).toBe(true);
      return ["saved","summoned"].map(tag => {
        const entity = response.result!.find(e => e.tags.includes(tag));
        expect(entity).toBeDefined();
        expect(entity!.invisible).toBe(true);
        return {tag,health:entity!.health};
      });
    };
    expect(await observe()).toEqual(expected!);
    server = await server.restart();
    await expect.poll(observe,{timeout:15_000}).toEqual(expected!);
  } finally {await server?.stop();rmSync(work,{recursive:true,force:true});}
});
