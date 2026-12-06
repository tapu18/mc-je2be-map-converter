import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths, rewriteResources } from "@je2be/bridge";
import { signClickKey, type SignClickTable } from "@je2be/core";
import { JavaWorld, collectDatapacks, javaGrammarSources, loadRewriteContext, setupJavaGrammar, fixedJavaVersion, signClicksInChunk, writeInitPack } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { ClickClient } from "../../../poc/tellraw-click/java-client.ts";
import { diamondAt, goldAt, signs, signBot as bot, signClicks, signDatapack, signLines, signPlayer, worldSign, worldSignCommand } from "../../bridge/src/scenario/runtime-host/sign-click.ts";

function offlineProfile(name: string) {
  const bytes = createHash("md5").update("OfflinePlayer:" + name).digest();
  bytes[6] = (bytes[6]! & 15) | 48; bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return {name, uuid: [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-")};
}

/** Whitelist the offline bot, connect it and wait until it is in the world. */
async function withBot<T>(java: JavaServer, server: Parameters<typeof ClickClient.connect>[1], body: (client: ClickClient) => Promise<T>): Promise<T> {
  const whitelist = join(dirname(java.worldDirectory), "whitelist.json");
  const previous = existsSync(whitelist) ? readFileSync(whitelist, "utf8") : undefined;
  writeFileSync(whitelist, JSON.stringify([...JSON.parse(previous ?? "[]"), offlineProfile(bot)]));
  try {
    await java.exec("whitelist reload"); await java.exec("whitelist on");
    const client = ClickClient.connect(bot, server);
    try {
      await expect.poll(() => {
        if (client.error) throw client.error;
        return java.exec(`execute if entity ${bot}`);
      }, {timeout: 15_000}).toContain("Test passed");
      return await body(client);
    } finally { client.close(); }
  } finally {
    if (previous === undefined) rmSync(whitelist, {force: true}); else writeFileSync(whitelist, previous);
  }
}

/** Right-click the south face of a sign and wait for the server to acknowledge the use. */
async function useSign(client: ClickClient, x: number) {
  const ack = client.acknowledged;
  client.useItemOn([x, 80, 5], 3);
  await expect.poll(() => client.acknowledged > ack).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 300));
}

it("matches Java's non-OP sign clicks: player executor, sign center, facing side, line order and permission", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const rewrite = loadRewriteContext(resources, "snbt");
  const java = await startScenarioJava(signDatapack);
  const observations: unknown[] = [];
  let converted: ReturnType<typeof collectDatapacks>;
  let table: SignClickTable;
  let reports: ReturnType<typeof signClicksInChunk>["report"] = [];
  try {
    const run = (command: string) => java.exec(command);
    await run("fill 0 79 0 18 79 14 stone");
    for (const objective of ["seq", "clicked"]) await run(`scoreboard objectives add ${objective} dummy`);
    await run("scoreboard objectives add choice trigger");
    await run("scoreboard players set #ten seq 10");
    await loadScenarioDatapack(java, signDatapack, []);
    expect(await run("function probe:place")).toContain("Running function");
    expect(await run(worldSignCommand)).toContain("Changed the block");
    await withBot(java, undefined, async client => {
      await run(`tp ${bot} ${signPlayer.join(" ")} 180 0`);
      await run(`scoreboard players set ${bot} clicked 0`);
      await run(`scoreboard players enable ${bot} choice`);
      const score = async (holder: string, objective: string) => Number(/has (-?\d+)/.exec(await run(`scoreboard players get ${holder} ${objective}`))?.[1] ?? 0);
      const block = async ([x, y, z]: readonly number[], id: string) => (await run(`execute if block ${x} ${y} ${z} ${id}`)).includes("Test passed");
      for (const x of signClicks) {
        await run("scoreboard players set #order seq 0");
        await useSign(client, x);
        observations.push([x, await score("#order", "seq"), await score(bot, "clicked"), await score(bot, "choice"), await block(goldAt, "gold_block"), await block(diamondAt, "diamond_block")]);
      }
      expect(await run(`execute if entity @a[name=${bot},x=${signPlayer[0]},y=${signPlayer[1]},z=${signPlayer[2]},distance=..0.01]`)).toContain("Test passed");
    });
    converted = collectDatapacks(java.worldDirectory, {mappings: rewrite.mappings, blocksJson: resources.blocksJson});
    await java.dump({});
    const world = new JavaWorld(java.worldDirectory);
    const found = [...world.chunks("minecraft:overworld")].map(chunk => signClicksInChunk(chunk, "minecraft:overworld", rewrite, world.dataVersion(), rewrite.blockDefaults));
    reports = found.flatMap(r => r.report);
    // Signs placed by the function are registered again by the converted setblock in BE.
    table = found.flatMap(r => r.table).filter(([key]) => key === signClickKey("minecraft:overworld", [worldSign, 80, 5]));
  } finally { await java.stop(); }
  const golden = new URL("./sign-click.java.json", import.meta.url);
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, JSON.stringify({observations}, null, 2) + "\n");
  expect({observations}).toEqual(JSON.parse(readFileSync(golden, "utf8")));
  expect(table).toHaveLength(1);
  // The saved chunk keeps the function-placed signs; only the unflagged one is reported as disabled in Java.
  expect(reports.find(r => r.pos[0] === 8)?.issues).toEqual([expect.stringContaining("allow_op_features")]);
  expect(reports.find(r => r.pos[0] === 9)?.issues).toEqual([expect.stringContaining("notacommand"), expect.stringContaining("op SignProbe")]);
  expect(converted!.report.diagnostics.map(d => d.error)).toEqual([expect.stringContaining("allow_op_features"), expect.stringContaining("notacommand"), expect.stringContaining("op SignProbe")]);

  const dir = mkdtempSync(join(paths.servers, "sign-click-"));
  try {
    writeInitPack(dir, [
      {objective: "seq", scores: [{participant: "#ten", score: 10}, {participant: "#order", score: 0}]},
      {objective: "clicked", scores: []},
      // Java's enable creates the holder's 0 score.
      {objective: "choice", criterion: "trigger", enabled: [bot], scores: [{participant: bot, score: 0}]},
    ], [], JSON.stringify({schemaVersion: 1, packs: converted!.packs}), "[]", converted!.nativeCommands, {}, [], undefined, undefined, undefined, table!);
    const pack = join(dir, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const [worldKey, worldClicks] = table![0]!;
    writeFileSync(join(pack, "scripts/probe.js"), `
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id === "probe:restarted") return afterRestart();
 if (id !== "probe:sign" || started) return; started = true;
 try {
  for (let i = 0; i < 200 && !main.session; i++) await system.waitTicks(1);
  const session = main.session;
  if (!session) throw Error("runtime session did not start");
  const dim = world.getDimension("overworld");
  dim.runCommand("fill 0 79 0 18 79 14 stone");
  const call = id => ({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",parser:"minecraft:function",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
  const placed = session.execute(call("probe:place"));
  if (placed.status !== "executed") throw Error("place failed "+JSON.stringify(placed));
  // The world sign stands where Chunker would convert it; its clicks come from the saved Java chunk (${worldKey}).
  dim.runCommand("setblock ${worldSign} 80 5 ${worldClicks.id} []");
  const p = spawnSimulatedPlayer({dimension: dim, x:${signPlayer[0]}, y:${signPlayer[1]}, z:${signPlayer[2]}}, "${bot}", GameMode.Survival);
  await system.waitTicks(5);
  p.teleport({x:${signPlayer[0]}, y:${signPlayer[1]}, z:${signPlayer[2]}}, {rotation: {x: 0, y: 180}});
  const scores = session.state.scores;
  // GameTest's interactWithBlock did not raise playerInteractWithBlock for a sign; using an item on it did (#589).
  const uncancelled = [];
  world.afterEvents.playerInteractWithBlock.subscribe(e => uncancelled.push(e.block.x));
  const block = ([x,y,z], id) => dim.getBlock({x,y,z}).typeId === "minecraft:"+id;
  const observations = [];
  for (const x of ${JSON.stringify(signClicks)}) {
   dim.runCommand("scoreboard players set #order seq 0");
   await system.waitTicks(10);
   p.useItemOnBlock(new ItemStack("minecraft:stick"), {x, y:80, z:5}, Direction.South, {x:0.5, y:0.5, z:0.5});
   await system.waitTicks(3);
   observations.push([x, scores.get("#order","seq") ?? 0, scores.get(p.name,"clicked") ?? 0, scores.get(p.name,"choice") ?? 0, block(${JSON.stringify(goldAt)}, "gold_block"), block(${JSON.stringify(diamondAt)}, "diamond_block")]);
  }
  console.warn("SIGN_RESULT "+JSON.stringify({observations, uncancelled, location: p.location}));
 } catch(e) {console.warn("SIGN_ERROR "+e+e.stack);}
});
// Signs placed by setblock keep their clicks across a restart; the cleared unflagged sign stays cleared.
async function afterRestart() {
 try {
  for (let i = 0; i < 200 && !main.session; i++) await system.waitTicks(1);
  const session = main.session;
  if (!session) throw Error("runtime session did not restart");
  const dim = world.getDimension("overworld");
  const p = spawnSimulatedPlayer({dimension: dim, x:${signPlayer[0]}, y:${signPlayer[1]}, z:${signPlayer[2]}}, "${bot}", GameMode.Survival);
  await system.waitTicks(5);
  const scores = session.state.scores, observations = [];
  for (const x of [${signs.context}, ${worldSign}, ${signs.unflagged}]) {
   await system.waitTicks(10);
   p.useItemOnBlock(new ItemStack("minecraft:stick"), {x, y:80, z:5}, Direction.South, {x:0.5, y:0.5, z:0.5});
   await system.waitTicks(3);
   observations.push([x, scores.get(p.name,"clicked") ?? 0, scores.get(p.name,"choice") ?? 0]);
  }
  console.warn("SIGN_RESTARTED "+JSON.stringify(observations));
 } catch(e) {console.warn("SIGN_ERROR "+e+e.stack);}
}
`);
    let bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 sign_probe");
      bds.console("scriptevent probe:sign run");
      const line = await bds.waitForLog(l => /SIGN_(RESULT|ERROR)/.test(l), 60_000, "sign click comparison");
      expect(line).not.toContain("SIGN_ERROR");
      const result = JSON.parse(line.split("SIGN_RESULT ")[1]!);
      expect(result.observations).toEqual(observations);
      // Registered sides cancel BE's own interaction (sign editing); the child-only and unflagged signs do not.
      expect(result.uncancelled).toEqual([signs.child, signs.unflagged]);
      expect(result.location).toEqual({x: signPlayer[0], y: signPlayer[1], z: signPlayer[2]});
      bds = await bds.restart();
      bds.console("scriptevent probe:restarted run");
      const after = await bds.waitForLog(l => /SIGN_(RESTARTED|ERROR)/.test(l), 60_000, "sign clicks after restart");
      expect(after).not.toContain("SIGN_ERROR");
      // From Java's final state (clicked 1120, trigger consumed): the context sign adds 10, the world sign 100.
      expect(JSON.parse(after.split("SIGN_RESTARTED ")[1]!)).toEqual([[signs.context, 1130, 3], [worldSign, 1230, 3], [signs.unflagged, 1230, 3]]);
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 240_000);

it("runs clicks of a sign without allow_op_features in Java 26.2, before the gate", async () => {
  const grammar = await setupJavaGrammar(javaGrammarSources().find(s => s.version === "26.2")!);
  const java = await JavaServer.start({runtime: {java: grammar.java, serverDirectory: grammar.serverDirectory}});
  try {
    await java.exec("fill 0 79 0 18 79 14 stone");
    await java.exec("scoreboard objectives add clicked dummy");
    const click = {text: "c", click_event: {action: "run_command", command: "/scoreboard players add @s clicked 5"}};
    expect(await java.exec(`setblock 7 80 5 oak_sign[rotation=0]{front_text:{messages:${signLines([click])}}}`)).toContain("Changed the block");
    const server = {directory: grammar.serverDirectory, packets: join(dirname(grammar.commandsPath), "packets.json"), protocol: 776};
    await withBot(java, server, async client => {
      await java.exec(`tp ${bot} ${signPlayer.join(" ")} 180 0`);
      await java.exec(`scoreboard players set ${bot} clicked 0`);
      await useSign(client, 7);
      await expect.poll(() => java.exec(`scoreboard players get ${bot} clicked`)).toContain("has 5");
    });
  } finally { await java.stop(); }
}, 120_000);
