// #1031: 容器の lock の値の正規化、ブロックの置き換え、大きいチェストの片側だけの鍵を Java がどう扱うか。
// JE2BE_LOCK_RESULTS にディレクトリを渡すと結果を書き出す。基本の規則（素手・オフハンド・しゃがみ）は poc/block-nbt-keys にある。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { JavaServer } from "@je2be/bridge";
import { startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../packages/bridge/src/scenario/run.ts";

const here = dirname(fileURLToPath(import.meta.url));
const bot = "LockAlice";

/** Lock values written with `data modify … lock set value`. */
const values = [
  "{items:stone}", "{items:[stone]}", "{items:[stone,dirt]}", "{items:[]}", '{items:"#minecraft:planks"}', "{items:not_an_item}",
  "{}", '""', '"abc"', "5", "{unknown:1}", "{items:stone,unknown:1}",
  "{count:2}", "{count:{min:2}}", "{count:{min:2,max:2}}", "{count:{}}",
  '{components:{custom_name:"x"}}', '{components:{custom_name:{text:"x"}}}', '{components:{custom_name:{text:"x",color:"red"}}}', '{components:{item_name:"x"}}',
  "{components:{custom_data:{a:1}}}", "{components:{custom_data:{}}}", "{components:{}}", "{components:{custom_model_data:{floats:[1.0f]}}}", "{components:{unbreakable:{}}}",
  "{predicates:{custom_data:{a:1}}}", '{predicates:{custom_data:"{a:1}"}}', "{predicates:{}}", "{predicates:{custom_model_data:{}}}", "{predicates:{damage:{damage:{min:1}}}}",
];
const blocks = ["chest", "trapped_chest", "copper_chest", "barrel", "hopper", "dispenser", "dropper", "furnace", "blast_furnace", "smoker", "brewing_stand", "white_shulker_box", "crafter", "beacon", "ender_chest", "jukebox", "lectern", "decorated_pot", "chiseled_bookshelf"];

it("records how Java normalizes lock and when a locked container loses it", async () => {
  const java = await startScenarioJava({functions: {}}, undefined, JavaServer.startCarpet);
  const results: Record<string, unknown> = {};
  try {
    const run = async (command: string) => (await java.exec(command)).replace(/^Modified block data.*$/, "ok");
    const at = "8 80 10";
    const test = async (condition: string) => /Test passed/.test(await java.exec(`execute ${condition}`));
    const lockOf = async (pos = at) => (await java.exec(`data get block ${pos} lock`)).replace(/^.*block data: /, "").replace(/^Found no elements.*$/, "none");
    const place = async (block: string) => { await run("fill 6 79 9 11 82 11 air"); await run(`setblock ${at} ${block}`); };
    await run("tick freeze");
    await run("fill 0 78 0 20 78 20 stone");
    await run("fill 6 79 6 10 79 8 stone");
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);

    const set: Record<string, unknown> = results.set = {};
    for (const value of values) {
      await place("barrel");
      const write = `data modify block ${at} lock set value ${value}`;
      set[value] = {first: await run(write), lock: await lockOf(), again: await run(write)};
    }
    const merge: Record<string, unknown> = results.merge = {};
    for (const value of ["{lock:{items:stone}}", '{lock:""}', "{lock:{count:2}}"]) {
      await place('barrel{lock:{items:"minecraft:barrier"}}');
      merge[value] = {first: await run(`data merge block ${at} ${value}`), lock: await lockOf(), again: await run(`data merge block ${at} ${value}`)};
    }
    const paths: Record<string, unknown> = results.paths = {};
    const barrier = 'barrel{lock:{items:"minecraft:barrier"}}';
    for (const command of [
      `data get block ${at} lock`, `data get block ${at} lock.items`, `data get block ${at} Lock`,
      `data remove block ${at} lock.items`, `data modify block ${at} lock.items set value "minecraft:stone"`, `data modify block ${at} lock.count set value 2`,
      `data modify block ${at} lock merge value {count:2}`, `data modify block ${at} Lock set value "a"`, `data remove block ${at} Lock`,
    ]) { await place(barrier); paths[command] = [await run(command), await lockOf()]; }
    await place(barrier);
    paths.filters = [await test(`if data block ${at} lock{items:"minecraft:barrier"}`), await test(`if data block ${at} lock{items:"barrier"}`), await test(`if data block ${at} {lock:{items:"minecraft:barrier"}}`), await test(`if block ${at} barrel{lock:{items:"minecraft:barrier"}}`)];

    const types: Record<string, unknown> = results.blocks = {};
    for (const block of blocks) {
      await place(block);
      types[block] = [await run(`data modify block ${at} lock set value {items:"minecraft:barrier"}`), await lockOf()];
    }

    const replaced: Record<string, unknown> = results.replaced = {};
    for (const command of [
      `setblock ${at} barrel`, `setblock ${at} barrel[facing=up]`, `setblock ${at} barrel replace`, `setblock ${at} barrel destroy`, `setblock ${at} barrel{}`, `setblock ${at} barrel{Items:[]}`,
      `setblock ${at} barrel{lock:{items:"minecraft:stone"}}`, `setblock ${at} chest`, `fill 8 80 10 8 80 10 barrel[facing=up]`, `fill 8 80 10 8 80 10 barrel destroy`, `data merge block ${at} {Items:[]}`,
    ]) { await place(barrier); replaced[command] = [await run(command), await lockOf()]; }
    await place(barrier);
    await run("clone 8 80 10 8 80 10 10 80 10");
    replaced.cloneCopies = await lockOf("10 80 10");
    await run("setblock 10 80 10 barrel[facing=up]{lock:{items:stone}}");
    await run("setblock 8 80 10 barrel destroy");
    replaced.cloneOver = [await run("clone 8 80 10 8 80 10 10 80 10"), await lockOf("10 80 10")];

    const reset = async (main?: string) => {
      await run(`tp ${bot} 8.5 80 8.5`);
      await run(`clear ${bot}`);
      if (main && main !== "air") expect(await run(`item replace entity ${bot} weapon.mainhand with ${main}`)).toContain("Replaced");
      await javaTicks(java, 12);
    };
    const opens = async (main: string | undefined, x = 8.5) => {
      await reset(main);
      await run(`player ${bot} look at ${x} 80.5 10.1`);
      await run(`player ${bot} use once`);
      await javaTicks(java, 5);
      return test("if block 8 80 10 barrel[open=true]");
    };
    const keys: Record<string, Record<string, boolean>> = results.keys = {};
    for (const [lock, stacks] of Object.entries({
      '{components:{custom_name:"x"}}': ["stick", "stick[custom_name=x]", 'stick[custom_name={text:"x"}]', 'stick[custom_name={text:"x",color:"red"}]', "stick[item_name=x]"],
      '{components:{custom_name:\'"x"\'}}': ["stick[custom_name=x]", "stick[custom_name='\"x\"']"],
      "{items:[stone,dirt]}": ["stone", "dirt", "stick"],
      "{count:2}": ["stone", "stone 2", "stone 3"],
      "{}": ["stick", "air"],
      "{items:[]}": ["stick", "air"],
      "{components:{custom_data:{a:1}}}": ["stick[custom_data={a:1}]", "stick[custom_data={a:1,b:2}]"],
      "{predicates:{custom_data:{a:1}}}": ["stick[custom_data={a:1}]", "stick[custom_data={a:1,b:2}]", "stick[custom_data={b:2}]"],
    })) {
      await place(`barrel{lock:${lock}}`);
      const row: Record<string, boolean> = keys[lock] = {};
      for (const stack of stacks) row[stack] = await opens(stack);
    }

    // Both halves of a double chest (facing north, the left half is the western one). Opening a half unpacks its loot table.
    const double: Record<string, unknown> = results.double = {};
    for (const locked of [[], [8], [9], [8, 9]]) for (const clicked of [8, 9]) {
      await place("air");
      const lock = (x: number) => locked.includes(x) ? `lock:{items:"minecraft:barrier"},` : "";
      await run(`setblock 8 80 10 chest[facing=north,type=left]{${lock(8)}LootTable:"minecraft:chests/igloo_chest"}`);
      await run(`setblock 9 80 10 chest[facing=north,type=right]{${lock(9)}LootTable:"minecraft:chests/igloo_chest"}`);
      const open = async (stack?: string) => {
        await reset(stack);
        await run(`player ${bot} look at ${clicked}.5 80.5 10.1`);
        await run(`player ${bot} use once`);
        await javaTicks(java, 5);
        return [!await test("if data block 8 80 10 LootTable"), !await test("if data block 9 80 10 LootTable")];
      };
      double[`locked ${locked.join("+") || "none"}, clicked ${clicked}`] = {stick: await open("stick"), key: await open("barrier")};
    }
  } finally {
    const output = process.env.JE2BE_LOCK_RESULTS;
    if (output) writeFileSync(join(output, "results.java.json"), JSON.stringify(results, null, 2) + "\n");
    await java.stop();
  }
  expect(results).toEqual(JSON.parse(readFileSync(join(here, "results.java.json"), "utf8")));
}, 240_000);
