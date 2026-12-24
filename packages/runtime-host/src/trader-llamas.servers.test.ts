// #1305: Bedrock gives every new wandering trader two leashed llamas. Those that Java saved or summoned have none.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines, paths } from "@je2be/bridge";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { buildConvertedWorld } from "../../bridge/src/scenario/run.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const ir = (line: string) => { const parsed = parser.parse(line); if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`); return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(line, parsed.nodes)}); };
const summons = ["summon wandering_trader 24.5 88 8.5", 'summon wandering_trader 24.5 88 24.5 {PersistenceRequired:1b,Tags:["summoned"]}'];

const observer = `
import {system, world} from "@minecraft/server";
import {session, deserializeCommandIR} from "./main.js";
const lines = ${JSON.stringify(summons.map(ir))};
const dim = () => world.getDimension("overworld");
/** Traders, all llamas, and the leads that a llama would drop. */
const look = () => ({
  traders: dim().getEntities({type: "minecraft:wandering_trader"}).length,
  llamas: dim().getEntities({type: "minecraft:trader_llama"}).map(e => e.getTags().join()),
  leads: dim().getEntities({type: "minecraft:item"}).length,
});
const ops = {
  async saved() { await system.waitTicks(40); return look(); },
  async summoned() {
    const results = lines.map(line => session.execute(deserializeCommandIR(line).document.ir).core?.result), each = [];
    // As the commands of each tick see them: this interval, like the runtime tick, is registered after the one that removes them.
    const interval = system.runInterval(() => each.push(look().llamas.length), 1);
    await system.waitTicks(40);
    system.clearRun(interval);
    return {results, most: Math.max(...each), ...look()};
  },
  // The llamas still come with a trader that the runtime did not create, so the counts above are not empty by chance.
  async native() { dim().spawnEntity("minecraft:wandering_trader", {x: 8.5, y: 88, z: 24.5}); await system.waitTicks(40); return look(); },
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "test:trader") return;
  (async () => {
    while (!session || !dim().getEntities({tags: ["saved"]}).length || !dim().getEntities({tags: ["java_llama"]}).length) await system.waitTicks(1);
    console.warn("TRADER_TEST " + JSON.stringify(await ops[message]()));
  })().catch(error => console.warn("TRADER_TEST " + JSON.stringify({error: String(error) + error.stack})));
});`;

it("adds no llamas to a saved or summoned wandering trader", async () => {
  const {work, world} = await buildConvertedWorld({
    id: "trader-llamas", description: "", setup: ["gamerule spawn_mobs false", "fill 0 87 0 31 87 31 stone", "fill 0 88 0 31 90 31 glass outline", "fill 1 88 1 30 90 30 air",
      'summon wandering_trader 8.5 88 8.5 {PersistenceRequired:1b,Tags:["saved"]}', 'summon trader_llama 12.5 88 16.5 {PersistenceRequired:1b,Tags:["java_llama"]}'],
    actions: [], observe: {},
  }, []);
  let bds: BedrockServer | undefined;
  try {
    const pack = join(world, "behavior_packs/je2be_init"), file = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(file, "utf8"));
    // Java itself saved one trader and the llama that was summoned, and no other.
    const {entities} = await import(/* @vite-ignore */ `data:text/javascript;base64,${readFileSync(join(pack, "scripts/data.js")).toString("base64")}`) as {entities: {type: string}[]};
    expect(entities.map(({type}) => type).sort()).toEqual(["minecraft:trader_llama", "minecraft:wandering_trader"]);
    writeFileSync(join(pack, "scripts/observer.js"), observer);
    manifest.modules[0].entry = "scripts/observer.js";
    writeFileSync(file, JSON.stringify(manifest));
    bds = await BedrockServer.start({world, worldSettings: "preserve", tickingArea: [0, 0, 31, 31]});
    const measure = async (step: string) => {
      const from = bds!.log.length;
      bds!.console(`scriptevent test:trader ${step}`);
      await expect.poll(() => bds!.log.slice(from).some(line => line.includes("TRADER_TEST ")), {timeout: 60_000, interval: 100}).toBe(true);
      const row = jsonLines<Record<string, any>>(bds!.log.slice(from), "TRADER_TEST")[0];
      console.log(step, JSON.stringify(row));
      return row;
    };
    expect(await measure("saved")).toEqual({traders: 1, llamas: ["java_llama"], leads: 0});
    expect(await measure("summoned")).toEqual({results: [1, 1], most: 1, traders: 3, llamas: ["java_llama"], leads: 0});
    bds = await bds.restart();
    expect(await measure("saved")).toEqual({traders: 3, llamas: ["java_llama"], leads: 0});
    const native = await measure("native");
    expect(native).toMatchObject({traders: 4, leads: 0});
    expect(native!.llamas.sort()).toEqual(["", "", "java_llama"]);
  } finally {
    await bds?.stop();
    rmSync(work, {recursive: true, force: true});
  }
}, 300_000);
