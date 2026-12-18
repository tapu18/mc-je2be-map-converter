// #1048: ランタイムが LOAD を受け持つための前提。赤石の読み取り、名前のない LOAD、未読み込み位置への配置。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { buildMcstructure, nbt } from "@je2be/core";

const loader = (name: string) => buildMcstructure({size: [1, 1, 1], blocks: [{
  pos: [0, 0, 0], name: "minecraft:structure_block", states: {structure_block_type: "load"},
  blockEntity: nbt.compound({
    id: nbt.string("StructureBlock"), data: nbt.int(2), structureName: nbt.string(name),
    xStructureOffset: nbt.int(4), yStructureOffset: nbt.int(0), zStructureOffset: nbt.int(0),
    xStructureSize: nbt.int(1), yStructureSize: nbt.int(1), zStructureSize: nbt.int(1), integrity: nbt.float(100),
  }),
}]});

it("records the redstone and structure reads that the runtime relies on", async () => {
  const pack = createDataPack({named: loader("je2be:gold"), empty: loader(""), gold: buildMcstructure({size: [1, 1, 1], blocks: [{pos: [0, 0, 0], name: "minecraft:gold_block"}]})});
  const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"));
  writeFileSync(join(pack, "scripts/main.js"), `
import { system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const at = (x, y = -50, z = 8) => dim().getBlock({x, y, z});
const run = c => { try { return dim().runCommand(c).successCount; } catch (e) { return "error: " + String(e).split("\\n")[0]; } };
const power = x => { try { return at(x).getRedstonePower() ?? null; } catch (e) { return String(e); } };
const series = async (x, command, ticks = 8) => { if (command) run(command); const r = []; for (let i = 0; i < ticks; i++) { r.push([power(x), at(x + 4).typeId.slice(10)]); await system.waitTicks(1); } return r; };
async function probe() {
 const r = {};
 for (const [label, x, name] of [["named", 4, "named"], ["empty", 14, "empty"]]) {
  run("structure load je2be:" + name + " " + x + " -50 8");
  const s = r[label] = {type: at(x).typeId, idle: await series(x, undefined, 4)};
  s.on = await series(x, "setblock " + x + " -49 8 redstone_block");
  s.off = await series(x, "setblock " + x + " -49 8 air");
  run("setblock " + (x + 4) + " -50 8 air");
  run("setblock " + x + " -49 8 redstone_block"); s.pulse = await series(x, "setblock " + x + " -49 8 air");
  run("setblock " + (x + 4) + " -50 8 air");
  s.lever = await series(x, 'setblock ' + x + ' -49 8 lever ["lever_direction"="up_north_south","open_bit"=true]');
  run("setblock " + x + " -49 8 air"); await system.waitTicks(6);
  run("setblock " + (x + 4) + " -50 8 air");
  run("setblock " + x + " -49 8 stone");
  s.through = await series(x, 'setblock ' + x + ' -48 8 lever ["lever_direction"="up_north_south","open_bit"=true]');
 }
 const s = world.structureManager.get("je2be:gold"); r.size = s && {...s.size}; r.missing = world.structureManager.get("je2be:none") === undefined;
 const far = {x: 2008, y: -50, z: 2008};
 r.unloaded = {loaded: dim().isChunkLoaded(far), command: run("structure load je2be:gold 2008 -50 2008")};
 try { world.structureManager.place("je2be:gold", dim(), {...far, x: 2012}); r.unloaded.place = "ok"; } catch (e) { r.unloaded.place = String(e).split("\\n")[0]; }
 run("tickingarea add 2000 -50 2000 2015 -50 2015 far true");
 for (let i = 0; i < 400 && !dim().getBlock(far); i++) await system.waitTicks(1);
 await system.waitTicks(20);
 r.unloaded.after = [dim().getBlock(far)?.typeId, dim().getBlock({...far, x: 2012})?.typeId];
 return r;
}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:run") return;
 try { console.warn("LOAD_RESULT " + JSON.stringify(await probe())); } catch (e) { console.warn("LOAD_ERROR " + e + e.stack); }
});
`);
  let result: unknown;
  try {
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    try {
      bds.console("scriptevent probe:run run");
      const line = await bds.waitForLog(l => /LOAD_(RESULT|ERROR)/.test(l), 90_000, "probe");
      expect(line).not.toContain("LOAD_ERROR");
      result = JSON.parse(line.split("LOAD_RESULT ")[1]!);
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
  const file = new URL("./results.bedrock.json", import.meta.url);
  if (process.env.JE2BE_LOAD_RESULTS) writeFileSync(file, JSON.stringify(result, null, 1) + "\n");
  expect(result).toEqual(JSON.parse(readFileSync(file, "utf8")));
});
