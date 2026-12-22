// #1048: LOAD ストラクチャーブロックの name の正規化と、赤石での起動を Java がどう扱うか。
// JE2BE_LOAD_RESULTS=1 を付けると results.java.json を書き直す。
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { startScenarioJava, loadScenarioDatapack } from "../../packages/bridge/src/scenario/datapack.ts";
import { JavaServer } from "@je2be/bridge";

const resultsFile = new URL("./results.java.json", import.meta.url);
const template = (block: string) => `{DataVersion:5023,size:[2,1,1],palette:[{id:"minecraft:${block}"}],blocks:[{pos:[0,0,0],state:0}],entities:[]}`;
const load = "20 80 20", above = "20 81 20", target = "24 80 20";
const pack = {
  structures: {
    "probe:a": template("gold_block"), "probe:b": template("emerald_block"), "minecraft:b": template("diamond_block"),
    "probe:power": template("redstone_block"),
  },
  functions: {
    "probe:pulse": [
      `setblock ${above} redstone_block`,
      `execute store success score inside r if block ${target} gold_block`,
      `setblock ${above} air`,
    ],
    "probe:double": [
      `setblock ${above} redstone_block`, `setblock ${above} air`,
      `data modify block ${load} name set value "probe:b"`,
      `setblock ${above} redstone_block`, `setblock ${above} air`,
    ],
  },
};

it("records how Java names and triggers a LOAD structure block", async () => {
  const java = await startScenarioJava(pack, undefined, options => JavaServer.start({...options, forceload: [0, 0, 31, 31]}));
  const results: Record<string, unknown> = {};
  try {
    await loadScenarioDatapack(java, pack, []);
    const run = async (command: string) => (await java.exec(command)).replace(/^Modified block data.*$/, "ok")
      .replace(/^The game time is \d+ /, "The game time is N ");
    const read = async (key: string, pos = load) => (await java.exec(`data get block ${pos} ${key}`)).replace(/^.*block data: /, "");
    const is = async (pos: string, block: string) => (await java.exec(`execute if block ${pos} ${block}`)).startsWith("Test passed");
    const found = async (pos = target) => {
      for (const block of ["gold_block", "emerald_block", "diamond_block", "redstone_block", "stone", "air"]) if (await is(pos, block)) return block;
      return "other";
    };
    const block = (name = "probe:a", more = "") => `structure_block[mode=load]{mode:"LOAD",name:"${name}",posX:4,posY:0,posZ:0,sizeX:2,sizeY:1,sizeZ:1${more}}`;
    const reset = async (name?: string, more?: string) => {
      await run("fill 16 78 16 30 84 24 air");
      await run(`setblock ${load} ${block(name, more)}`);
      await run(`setblock ${target} stone`);
    };
    await run("scoreboard objectives add r dummy");

    const names: Record<string, unknown> = results.names = {};
    for (const value of ['"probe:b"', '"b"', '"minecraft:b"', '"probe:a"', '""', '"Bad Name"', '"a:b:c"', '":b"', '"probe:"', '"probe:missing"', "5", "{a:1}", '"probe:x/y"', '"probe:../y"']) {
      await reset();
      const write = `data modify block ${load} name set value ${value}`;
      names[value] = {first: await run(write), name: await read("name"), again: await run(write)};
    }
    const writes: Record<string, unknown> = results.writes = {};
    await run(`summon armor_stand 18 80 18 {Tags:[holder],NoGravity:1b,equipment:{mainhand:{id:"stick",count:1,components:{"minecraft:custom_data":{room:"minecraft:b",n:5}}}}}`);
    const item = 'entity @e[tag=holder,limit=1] equipment.mainhand.components."minecraft:custom_data"';
    for (const command of [`data remove block ${load} name`, `data merge block ${load} {name:"b"}`, `data modify block ${load} name set from ${item}.room`,
      `data modify block ${load} name set string ${item}.room`, `data modify block ${load} name set string ${item}.room 10`, `data modify block ${load} name set string ${item}.n`,
      `data modify block ${load} name set string ${item}.none`, `data modify block ${load} name append value "x"`, `data modify block ${load} posX set value 100`, `data modify block ${load} rotation set value "BAD"`,
      `execute store result block ${load} name int 1 run time query gametime`]) {
      await reset();
      writes[command] = [await run(command), await read("name"), await read("posX"), await read("rotation")];
    }
    await reset("b");
    results.saved = {name: await read("name"), root: await java.exec(`data get block ${load}`)};
    results.filters = {
      full: await run(`execute if data block ${load} {name:"minecraft:b"}`), short: await run(`execute if data block ${load} {name:"b"}`),
      block: await run(`execute if block ${load} structure_block{name:"minecraft:b"}`), unless: await run(`execute unless data block ${load} {name:"probe:a"}`),
    };

    const sides: Record<string, unknown> = results.triggers = {};
    const trigger = async (label: string, commands: string[], name?: string, more?: string) => {
      await reset(name, more);
      const out: string[] = [];
      for (const command of commands) out.push(await run(command));
      sides[label] = {found: await found(), powered: await read("powered"), out};
    };
    for (const [label, pos] of [["up", above], ["down", "20 79 20"], ["west", "19 80 20"], ["east", "21 80 20"], ["north", "20 80 19"], ["south", "20 80 21"], ["far", "20 82 20"]] as const) {
      await trigger(label, [`setblock ${pos} redstone_block`]);
    }
    await trigger("strict", [`setblock ${above} redstone_block strict`]);
    await trigger("fill", ["fill 19 81 19 21 81 21 redstone_block"]);
    await trigger("clone", ["setblock 20 84 20 redstone_block", `clone 20 84 20 20 84 20 ${above}`]);
    await trigger("lever", ["setblock 20 81 20 lever[face=floor,powered=true]"]);
    await trigger("stone with lever", ["setblock 20 81 20 stone", "setblock 20 82 20 lever[face=floor,powered=true]"]);
    await trigger("torch", ["setblock 20 79 20 redstone_torch"]);
    await trigger("block after power", [`setblock ${load} air`, `setblock ${above} redstone_block`, `setblock ${load} ${block()}`]);
    await trigger("still powered", [`setblock ${above} redstone_block`, `setblock ${target} stone`, "setblock 20 79 20 redstone_block"]);
    await trigger("rename while powered", [`setblock ${above} redstone_block`, `data modify block ${load} name set value "probe:b"`, `setblock ${target} stone`, `setblock ${above} redstone_block`]);
    await trigger("swap power", [`setblock ${above} redstone_block`, `setblock ${target} stone`, "setblock 20 79 20 redstone_block", `setblock ${above} air`]);
    await trigger("again", [`setblock ${above} redstone_block`, `setblock ${above} air`, `setblock ${target} stone`, `setblock ${above} redstone_block`]);
    await trigger("missing", [`setblock ${above} redstone_block`], "probe:missing");
    await trigger("invalid", [`setblock ${above} redstone_block`], "Bad Name");
    await trigger("fix while powered", [`setblock ${above} redstone_block`, `data modify block ${load} name set value "probe:a"`], "probe:missing");
    await trigger("save mode", [`setblock ${load} structure_block[mode=save]{mode:"SAVE",name:"probe:a",posX:4}`, `setblock ${above} redstone_block`]);
    await trigger("powered flag", [`setblock ${above} redstone_block`], "probe:a", ",powered:1b");
    await trigger("state only", [`setblock ${load} structure_block[mode=save]{mode:"LOAD",name:"probe:a",posX:4}`, `setblock ${above} redstone_block`]);
    await trigger("pulse", ["function probe:pulse"]);
    results.inside = await java.exec("scoreboard players get inside r");
    await trigger("double", ["function probe:double"]);
    // 配置されたテンプレートの赤石が、隣の LOAD ブロックを動かすか。
    await trigger("placed power", [`setblock 25 80 20 ${block("probe:a", "").replace("posX:4", "posX:-4")}`, `setblock 21 80 20 stone`, `setblock ${above} redstone_block`], "probe:power");
    results.placedPower = await found("21 80 20");

    // 配置先が読み込まれていない場合。48 は posX の上限。
    await run("setblock 8 80 8 " + block("probe:a").replace("posX:4", "posX:48").replace("posZ:0", "posZ:48"));
    const far = "56 80 56";
    const unloaded = {before: await run(`execute if loaded ${far}`), power: await run("setblock 8 81 8 redstone_block")};
    await run("forceload add 56 56");
    for (let i = 0; i < 200 && !(await java.exec(`execute if loaded ${far}`)).startsWith("Test passed"); i++) await new Promise(r => setTimeout(r, 50));
    results.unloaded = {...unloaded, found: await found(far), position: await run('data modify block 500 80 500 name set value "probe:a"')};
  } finally { await java.stop(); }
  if (process.env.JE2BE_LOAD_RESULTS) writeFileSync(resultsFile, JSON.stringify(results, null, 2) + "\n");
  expect(results).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
});
