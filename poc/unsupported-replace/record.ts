// #997・#1235: 支えのないブロックの設置と置き換えを Java と BDS で測り、results.java.json と results.bedrock.json に書く。
// 実機テストの時間の枠（#1215）のため、全件のテストには入れない。使い方: node poc/unsupported-replace/record.ts
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { BedrockServer, JavaServer } from "@je2be/bridge";
import { jsonLines } from "../../packages/bridge/src/poc-kit.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { acquireServerTestLock } from "../../packages/bridge/src/server-test-lock.ts";
import { blocks, placementCases } from "./cases.ts";

const here = dirname(fileURLToPath(import.meta.url));
const save = (file: string, rows: object[]) => writeFileSync(join(here, file), `[\n${rows.map(row => "  " + JSON.stringify(row)).join(",\n")}\n]\n`);
const pause = () => new Promise(resolve => setTimeout(resolve, 150));

/** A closed and an open door of each kind, as a structure template of one column. */
const structures = Object.fromEntries(["iron_door", "oak_door"].flatMap(id => [false, true].map(open => {
  const state = (half: string) => `{id:"minecraft:${id}",properties:{facing:"south",half:"${half}",hinge:"left",open:"${open}",powered:"false"}}`;
  return [`probe:${id}_${open ? "open" : "closed"}`, `{DataVersion:5023,size:[1,2,1],palette:[${state("lower")},${state("upper")}],blocks:[{pos:[0,0,0],state:0},{pos:[0,1,0],state:1}],entities:[]}`];
})));

async function recordJava(): Promise<void> {
  const java = await startScenarioJava({structures, functions: {}}, undefined, options => JavaServer.start({...options, forceload: [0, 0, 63, 63]}));
  try {
    await loadScenarioDatapack(java, {structures, functions: {}}, []);
    const rows: object[] = [];
    const is = async (at: string, block: string) => (await java.exec(`execute if block ${at} ${block}`)).includes("Test passed");
    for (const floor of [true, false]) {
      const lower = "8 80 8", upper = "8 81 8";
      const reset = async () => {
        await java.exec("fill 6 78 6 10 85 10 air");
        if (floor) await java.exec("setblock 8 79 8 stone");
      };
      for (const id of ["iron_door", "oak_door"]) {
        const door = (open: boolean, half: string) => `${id}[facing=south,hinge=left,half=${half},open=${open}]`;
        const show = async (at: string) => await is(at, `${id}[open=true]`) ? `${id} open` : await is(at, id) ? `${id} closed` : await is(at, "air") ? "air" : "other";
        await java.exec("setblock 20 79 8 stone");
        await java.exec(`setblock 20 80 8 ${door(true, "lower")} strict`); await java.exec(`setblock 20 81 8 ${door(true, "upper")} strict`);
        const cases: Record<string, string[]> = {
          "none": [],
          "setblock lower": [`setblock ${lower} ${door(true, "lower")}`],
          "setblock upper": [`setblock ${upper} ${door(true, "upper")}`],
          "setblock lower and upper": [`setblock ${lower} ${door(true, "lower")}`, `setblock ${upper} ${door(true, "upper")}`],
          "fill lower": [`fill ${lower} ${lower} ${door(true, "lower")}`],
          "clone both": [`clone 20 80 8 20 81 8 ${lower}`],
          "structure place both": [`place template probe:${id}_open ${lower}`],
          "structure place both, same state": [`place template probe:${id}_closed ${lower}`],
          "structure block, both": [`setblock 8 84 8 structure_block[mode=load]{mode:"LOAD",name:"probe:${id}_open",posX:0,posY:-4,posZ:0,sizeX:1,sizeY:2,sizeZ:1}`, "setblock 8 85 8 redstone_block"],
          "structure place on air": [`setblock ${lower} air`, `setblock ${upper} air`, `place template probe:${id}_closed ${lower}`],
        };
        for (const [name, commands] of Object.entries(cases)) {
          await reset();
          await java.exec(`setblock ${lower} ${door(false, "lower")} strict`); await java.exec(`setblock ${upper} ${door(false, "upper")} strict`);
          await pause();
          const before = [await show(lower), await show(upper)], result: string[] = [];
          for (const command of commands) result.push(await java.exec(command));
          await pause();
          rows.push({block: id, floor, name, before, result, after: [await show(lower), await show(upper)]});
        }
      }
      for (const [name, [first, second]] of Object.entries(blocks)) {
        await reset();
        await java.exec(`setblock ${lower} ${first}`);
        await pause();
        const before = await is(lower, first), result = await java.exec(`setblock ${lower} ${second}`);
        await pause();
        rows.push({block: name, floor, name: "setblock", before, result, after: await is(lower, second.split("[")[0]!) ? second.split("[")[0] : "gone"});
      }
    }
    // #1235: placed for the first time, with the support that the direction needs.
    for (const {support, supportPlace, ids} of placementCases) if (support !== "none") await java.exec(`setblock ${supportPlace} ${ids[0]}`);
    const placed: object[] = [];
    const show = async (place: string, state: string) => await is(place, state) ? state.split("[")[0]! : "gone";
    for (const {block, support, method, place, java: state} of placementCases) {
      const result = await java.exec(method === "fill" ? `fill ${place} ${place} ${state}` : `setblock ${place} ${state}`);
      placed.push({block, support, name: method, result, placed: await show(place, state)});
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
    for (const [i, {place, java: state}] of placementCases.entries()) rows.push({...placed[i], after: await show(place, state)});
    save("results.java.json", rows);
  } finally { await java.stop(); }
}

async function recordBedrock(): Promise<void> {
  const pack = mkdtempSync(join(tmpdir(), "je2be-unsupported-replace-"));
  try {
    cpSync(join(here, "pack"), pack, {recursive: true});
    await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
    try {
      bds.console("scriptevent probe:unsupported go");
      await bds.waitForLog(line => line.includes('UNSUPPORTED {"name":"end"'), 120_000, "end");
      save("results.bedrock.json", jsonLines(bds.log, "UNSUPPORTED").slice(0, -1));
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
}

const release = await acquireServerTestLock();
try { await recordJava(); await recordBedrock(); } finally { release(); }
