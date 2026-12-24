import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { convertWorld, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";

// #1341: a button that a player breaks and places again has a facing the pack does not know. Its conditions fail instead of
// answering with the old facing. Java's side of everything else is in scenarios/convert/remembered-facing.json.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const [x, y, z] = [10, -59, 10], at = `${x} ${y} ${z}`;
const south = "stone_button[face=floor,facing=south]";
const datapack = {functions: {
  "t:clear": [`fill 14 ${y} 14 15 ${y} 14 stone`],
  "t:judge": [`execute if block ${at} ${south} run setblock 14 ${y} 14 gold_block`, `execute unless block ${at} ${south} run setblock 15 ${y} 14 gold_block`],
  "t:fill": [`fill ${at} ${at} stone replace ${south}`],
  "t:place": [`setblock ${at} ${south}`],
}};

it("forgets the facing of a button that a player placed again", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-remembered-"));
  try {
    const server = await startScenarioJava(datapack);
    try {
      for (const command of [`fill 4 ${y - 1} 4 16 ${y - 1} 16 stone`, `setblock ${at} ${south}`]) await server.exec(command);
      await loadScenarioDatapack(server, datapack, []);
    } finally { await server.stop(); }
    const converted = join(work, "converted");
    convertWorld(server.worldDirectory, converted, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});

    const pack = join(converted, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
const at = ${JSON.stringify({x, y, z})};
const call = id => ({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",parser:"minecraft:function",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
const run = id => main.session.execute(call(id));
const dim = () => world.getDimension("overworld");
const type = (block = at) => dim().getBlock(block)?.typeId.replace("minecraft:", "");
/** What \`if\` and \`unless\` let through. */
const judge = () => { run("t:clear"); run("t:judge"); return [14, 15].map(x => type({x, y: at.y, z: 14}) === "gold_block"); };
const fill = () => { run("t:fill"); return type(); };
const probe = async () => {
 const result = {saved: judge()};
 const player = spawnSimulatedPlayer({x: at.x + 0.5, y: at.y, z: at.z - 1.5, dimension: dim()}, "FacingBob", GameMode.Creative);
 await system.waitTicks(10);
 player.getComponent("minecraft:inventory").container.setItem(0, new ItemStack("minecraft:stone_button", 1));
 player.breakBlock(at);
 for (let i = 0; i < 40 && type() !== "air"; i++) await system.waitTicks(1);
 player.stopBreakingBlock();
 result.broken = [type(), ...judge()];
 await system.waitTicks(10);
 player.useItemInSlotOnBlock(0, {...at, y: at.y - 1}, Direction.Up, {x: 0.5, y: 1, z: 0.5});
 await system.waitTicks(5);
 result.placed = [type(), ...judge(), fill()];
 run("t:place");
 result.known = [...judge(), fill()];
 return result;
};
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:run") return;
 try {
  for (let i = 0; i < 400 && !(main.session && type()); i++) await system.waitTicks(1);
  console.warn("FACING_RESULT "+JSON.stringify(await probe()));
 } catch (e) { console.warn("FACING_ERROR "+e+e.stack); }
});
`);
    const bds = await BedrockServer.start({world: converted, betaApis: true, worldSettings: "preserve"});
    try {
      await bds.exec("tickingarea add 0 0 0 31 0 31 facing_probe");
      bds.console("scriptevent probe:run run");
      const line = await bds.waitForLog(l => /FACING_(RESULT|ERROR)/.test(l), 90_000, "probe");
      expect(line).not.toContain("FACING_ERROR");
      expect(JSON.parse(line.split("FACING_RESULT ")[1]!)).toEqual({
        saved: [true, false],
        broken: ["air", false, true],
        // Neither polarity holds, and the fill leaves the button.
        placed: ["stone_button", false, false, "stone_button"],
        known: [true, false, "stone"],
      });
    } finally { await bds.stop(); }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 300_000);
