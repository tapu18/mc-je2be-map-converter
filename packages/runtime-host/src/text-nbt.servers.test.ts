import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { nbtToPlain, readNbt, type NbtCompound } from "@je2be/core";
import { fixedJavaVersion, javaGrammarSources, loadRewriteContext, setupJavaGrammar, writeInitPack } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { bedrockRuns, clickCases, delegatedText, javaRuns, macroCases, packetPlaces, textBot as bot, textCases, textDatapack, textSetup, titleCases } from "../../bridge/src/scenario/runtime-host/text-nbt.ts";
import { ClickClient } from "../../../poc/tellraw-click/java-client.ts";

function offlineProfile(name: string) {
  const bytes = createHash("md5").update("OfflinePlayer:" + name).digest();
  bytes[6] = (bytes[6]! & 15) | 48; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return {name, uuid: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-")};
}
/** A component in network NBT: a root tag of any type without a name. Read it as the entry "" of a compound. */
const received = (data: Buffer) => nbtToPlain((readNbt(Buffer.concat([Buffer.from([10, 0, 0]), data.subarray(0, 1), Buffer.alloc(2), data.subarray(1), Buffer.alloc(1)]), "java").tag as NbtCompound).value.get("")!);

const names = Object.keys({...textCases, ...clickCases, ...macroCases, ...titleCases});

// Java's answer is what a client receives. BE has no API that reads what a client shows, so the delegated command and
// its success in BDS are compared instead.
it("shows nbt components of tellraw and title like Java 26.3 (#840)", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const rewrite = loadRewriteContext(resources, "snbt");
  const java = await startScenarioJava(textDatapack);
  const whitelist = join(dirname(java.worldDirectory), "whitelist.json");
  const previous = existsSync(whitelist) ? readFileSync(whitelist, "utf8") : undefined;
  const shown: Record<string, [place: string, component: unknown][]> = {};
  let converted: ReturnType<typeof collectDatapacks>;
  try {
    const run = (command: string) => java.exec(command);
    writeFileSync(whitelist, JSON.stringify([...JSON.parse(previous ?? "[]"), offlineProfile(bot)]));
    await run("whitelist reload"); await run("whitelist on");
    for (const line of textSetup) await run(line);
    await loadScenarioDatapack(java, textDatapack, []);
    const client = ClickClient.connect(bot);
    try {
      await expect.poll(() => {
        if (client.error) throw client.error;
        return run(`execute if entity ${bot}`);
      }, {timeout: 15_000}).toContain("Test passed");
      await run(`tp ${bot} 8.5 80 8.5`);
      expect(await run("function probe:setup")).toContain("Running function");
      for (const name of names) {
        const chats = client.messages.length, titles = client.titles.length;
        await run(`function probe:show_${name}${name in macroCases ? ' {key:"string"}' : ""}`);
        await run(`tellraw ${bot} "end:${name}"`);
        const end = (message: Buffer) => message.includes(`end:${name}`);
        await expect.poll(() => client.messages.slice(chats).some(end)).toBe(true);
        shown[name] = [
          ...client.messages.slice(chats).filter(message => !end(message)).map((message): [string, unknown] => ["chat", received(message.subarray(0, -1))]),
          ...client.titles.slice(titles).map(({packet, data}): [string, unknown] => [packetPlaces[packet]!, received(data)]),
        ];
      }
    } finally { client.close(); }
    converted = collectDatapacks(java.worldDirectory, {mappings: rewrite.mappings, blocksJson: resources.blocksJson});
    expect(converted.report.diagnostics.filter(({reason}) => reason !== "native rewrite changed")).toEqual([]);
  } finally {
    if (previous === undefined) rmSync(whitelist, {force: true}); else writeFileSync(whitelist, previous);
    await java.stop();
  }
  const golden = new URL("./text-nbt.java.json", import.meta.url);
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, `{\n${Object.entries(shown).map(([name, value]) => `  ${JSON.stringify(name)}: ${JSON.stringify(value)}`).join(",\n")}\n}\n`);
  expect(shown).toEqual(JSON.parse(readFileSync(golden, "utf8")));

  const dir = mkdtempSync(join(paths.servers, "text-nbt-"));
  try {
    writeInitPack(dir, {datapacks: {schemaVersion: 1, packs: converted.packs}, nativeCommands: converted.nativeCommands});
    const pack = join(dir, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { RuntimeSession, RuntimeState, deserializeCommandIR } from "./main.js";
import { datapacks } from "./datapacks.js";
import { nativeCommands } from "./data.js";
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:text" || started) return; started = true;
 try {
  const dim = world.getDimension("overworld");
  for (const line of ${JSON.stringify(textSetup)}) dim.runCommand(line);
  spawnSimulatedPlayer({dimension: dim, x:8.5,y:80,z:8.5}, ${JSON.stringify(bot)}, GameMode.Survival);
  const state = new RuntimeState(), native = new Map(nativeCommands);
  let sent = [];
  // Keep the texts handed to BE with the number of players BE reports.
  const delegate = RuntimeSession.prototype.native;
  RuntimeSession.prototype.native = function(context, command) {
    const result = delegate.call(this, context, command);
    if (/^(tellraw|title)/.test(command.command)) sent.push([command.command, result]);
    return result;
  };
  const runtime = new RuntimeSession(state, source => native.has(source) ? {command:native.get(source), completion:"synchronous"} : undefined,
   {failUndelegated: true, continueOnUnsupported: true, rewriteNative: true, itemIds: [["minecraft:diamond", "minecraft:diamond"], ["minecraft:stone", "minecraft:stone"]]});
  for (const pack of datapacks.packs) for (const [id, lines] of Object.entries(pack.functions)) state.functions.set(id, lines.map(line => {
    const r = deserializeCommandIR(line); if (!r.ok) throw Error(r.diagnostic); return r.document.ir;
  }));
  state.scores.addObjective("probe"); state.scores.set("#value", "probe", 7);
  const nodes = (id, args) => [{kind:"argument",name:"name",parser:"minecraft:function",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}, ...args ? [{kind:"argument",name:"arguments",parser:"minecraft:nbt_compound_tag",start:10+id.length,end:11+id.length,value:{kind:"nbt",value:args}}] : []];
  const call = (id, args) => runtime.execute({source:"function "+id,context:[],command:{name:"function",nodes:nodes(id, args)}}, {position:[0,0,0],rotation:[0,0],anchor:"feet",dimension:"minecraft:overworld"});
  const setup = call("probe:setup");
  if (setup.status !== "executed" || !setup.projection.ok) throw Error("setup failed "+JSON.stringify(setup));
  await system.waitTicks(2);
  const key = {type:"compound",value:new Map([["key",{type:"string",value:"string"}]])};
  for (const name of ${JSON.stringify(names)}) {
    sent = [];
    const result = call("probe:show_"+name, name.startsWith("macro_") ? key : undefined);
    console.warn("TEXT_CASE "+JSON.stringify([name, sent, result.core]));
  }
  console.warn("TEXT_DONE");
 } catch(e) {console.warn("TEXT_ERROR "+e+e.stack);}
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    const observed: Record<string, unknown> = {}, expected: Record<string, unknown> = {};
    const lines: string[] = [];
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 text_probe");
      bds.console("scriptevent probe:text run");
      const last = await bds.waitForLog(line => { if (line.includes("TEXT_CASE ")) lines.push(line); return /TEXT_(DONE|ERROR)/.test(line); }, 30_000, "text comparison");
      expect(last).not.toContain("TEXT_ERROR");
    } finally { await bds.stop(); }
    for (const line of lines) {
      const [name, sent, core] = JSON.parse(line.split("TEXT_CASE ")[1]!) as [string, [string, unknown][], unknown];
      observed[name] = sent.length ? sent.map(([command, result]) => {
        const {place, rawtext} = delegatedText(command);
        return [place, bedrockRuns(rawtext, {"#value": 7}), result];
      }) : core;
      expected[name] = shown[name]!.map(([place, component]) => [place, javaRuns(component), {success: true, result: 1}]);
    }
    expect(Object.keys(observed)).toEqual(names);
    expect(observed).toEqual(expected);
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 200_000);
