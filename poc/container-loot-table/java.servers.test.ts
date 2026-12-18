// #1032: `data modify block … LootTable set value` の成否、開いたときの中身の散らし方、あふれ、条件の `this` と位置を Java がどう扱うか。
// JE2BE_LOOT_TABLE_RESULTS にディレクトリを渡すと結果を書き出す。乱数で変わる値は、合計と範囲だけを残す。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { JavaServer } from "@je2be/bridge";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../packages/bridge/src/scenario/run.ts";

const here = dirname(fileURLToPath(import.meta.url));
const bot = "LootAlice", at = "8 80 10";
const item = (name: string, count?: number, condition?: object) => ({type: "minecraft:item", name: `minecraft:${name}`,
  ...(count !== undefined && {modifier: {type: "minecraft:set_count", count}}), ...(condition && {condition})});
const pool = (entry: object, rolls = 1) => ({rolls, entries: [entry]});
const lootTables = {
  "probe:stack": {pools: [pool(item("stone", 64))]},
  "probe:mixed": {pools: [pool(item("stone", 40)), pool(item("dirt", 7)), pool(item("iron_sword")), pool(item("sand", 150))]},
  "probe:zero": {pools: [pool(item("stone", 0)), pool(item("dirt", 1))]},
  "probe:swords": {pools: [pool(item("iron_sword"), 30)]},
  "probe:full": {pools: [pool(item("stone", 64), 27)]},
  "probe:context": {pools: [
    pool(item("stone", 1, {type: "minecraft:entity_properties", entity: "this", predicate: {"minecraft:entity_type": "minecraft:player"}})),
    pool(item("dirt", 1, {type: "minecraft:location_check", predicate: {position: {x: 8.5, y: 80.5, z: 10.5}}})),
    pool(item("sand", 1, {type: "minecraft:location_check", predicate: {position: {x: {min: 8, max: 9}, y: {min: 80, max: 81}, z: {min: 10, max: 11}}}})),
  ]},
};
const blocks = ["chest", "trapped_chest", "copper_chest", "barrel", "hopper[enabled=false]", "dispenser", "dropper", "white_shulker_box", "crafter", "furnace", "brewing_stand", "jukebox", "chiseled_bookshelf", "ender_chest", "stone"];

it("records how Java fills a container whose LootTable a command set", async () => {
  const datapack = {functions: {}, lootTables};
  const java = await startScenarioJava(datapack, undefined, JavaServer.startCarpet);
  const results: Record<string, unknown> = {};
  try {
    const run = async (command: string) => (await java.exec(command)).replace(/^Modified block data.*$/, "ok");
    const has = async (path: string) => /Test passed/.test(await java.exec(`execute if data block ${at} ${path}`));
    const place = async (block: string) => { await run(`setblock ${at} air`); await run(`setblock ${at} ${block}`); };
    const set = (table: string) => run(`data modify block ${at} LootTable set value ${table}`);
    /** [item, count] for each slot; reading Items does not unpack the table. */
    const content = async () => [...(await java.exec(`data get block ${at} Items`)).matchAll(/\{[^{}]*\}/g)].map(([entry]) =>
      [/id: "minecraft:(\w+)"/.exec(entry)![1]!, Number(/count: (\d+)/.exec(entry)![1])] as const);
    const total = (stacks: (readonly [string, number])[]) => {
      const sum: Record<string, number> = {};
      for (const [id, count] of stacks) sum[id] = (sum[id] ?? 0) + count;
      return Object.fromEntries(Object.entries(sum).sort(([a], [b]) => a < b ? -1 : 1));
    };
    const open = async () => {
      await run(`player ${bot} look at 8.5 80.5 10.1`);
      await run(`player ${bot} use once`);
      await javaTicks(java, 5);
      expect(await has("LootTable")).toBe(false);
      const stacks = await content();
      await run(`tp ${bot} 8.5 80 4.5`);
      await javaTicks(java, 2);
      await run(`tp ${bot} 8.5 80 8.5`);
      await javaTicks(java, 5);
      return stacks;
    };
    await loadScenarioDatapack(java, datapack, []);
    await run("tick freeze");
    await run("fill 0 78 0 20 78 20 stone");
    await run("fill 6 79 3 10 79 8 stone");
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);

    const types: Record<string, unknown> = results.blocks = {};
    for (const block of blocks) {
      await place(block);
      types[block] = {first: await set('"probe:stack"'), kept: await has("LootTable"), again: await set('"probe:stack"')};
    }
    const values: Record<string, unknown> = results.values = {};
    for (const value of ['"probe:none"', '""', '"Not Valid"', "5", "{}", '"mixed"']) {
      await place("barrel{Items:[{Slot:0b,id:apple,count:3}]}");
      values[value] = {set: await set(value), kept: await has("LootTable"), items: total(await content())};
    }

    const opened: Record<string, unknown> = results.opened = {};
    for (const [table, block] of [["mixed", "barrel"], ["zero", "barrel"], ["swords", "barrel"], ["full", "barrel"], ["context", "barrel"], ["swords", "hopper[enabled=false]"]] as const) {
      await place(`${block}{Items:[{Slot:0b,id:apple,count:3}]}`);
      await set(`"probe:${table}"`);
      opened[`${table} in ${block}`] = total(await open());
    }
    await place("barrel");
    await set('"probe:context"');
    await run(`execute if items block ${at} container.* *`);
    results.contextWithoutPlayer = total(await content());

    // `if items` unpacks the table the same way; it is faster than 60 clicks.
    const spread: Record<string, unknown> = results.spread = {};
    for (const [table, block] of [["stack", "barrel"], ["mixed", "barrel"], ["stack", "hopper[enabled=false]"]] as const) {
      const sizes: number[] = [], sums = new Set<string>();
      for (let i = 0; i < 60; i++) {
        await place(block);
        await set(`"probe:${table}"`);
        await run(`execute if items block ${at} container.* *`);
        const stacks = await content();
        sizes.push(stacks.length);
        sums.add(JSON.stringify(total(stacks)));
      }
      console.log(table, block, "slots used:", sizes.sort((a, b) => a - b).join(" "));
      spread[`${table} in ${block}`] = {totals: [...sums].map(sum => JSON.parse(sum)), splitsStacks: sizes.at(-1)! > (table === "stack" ? 1 : 6)};
    }
  } finally {
    const output = process.env.JE2BE_LOOT_TABLE_RESULTS;
    if (output) writeFileSync(join(output, "results.java.json"), JSON.stringify(results, null, 2) + "\n");
    await java.stop();
  }
  expect(results).toEqual(JSON.parse(readFileSync(join(here, "results.java.json"), "utf8")));
}, 240_000);
