// #1006: 容器の lock・LootTable と飾り壺の item を Java がどう扱うか。JE2BE_BLOCK_NBT_RESULTS にディレクトリを渡すと結果を書き出す。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { JavaServer } from "@je2be/bridge";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../packages/bridge/src/scenario/run.ts";

const here = dirname(fileURLToPath(import.meta.url));
const bot = "PotAlice";
const single = (name: string) => ({rolls: 1, entries: [{type: "minecraft:item", name}]});
const datapack = {functions: {}, lootTables: {
  "probe:two": {pools: [single("minecraft:stone"), single("minecraft:dirt")]},
  "probe:one": {pools: [single("minecraft:stone")]},
}};

it("records how Java treats lock, LootTable and the decorated pot item", async () => {
  const java = await startScenarioJava(datapack, undefined, JavaServer.startCarpet);
  const results: Record<string, unknown> = {};
  try {
    await loadScenarioDatapack(java, datapack, []);
    const run = (command: string) => java.exec(command);
    const at = "8 80 10", chest = `block ${at}`;
    /** The block NBT without the parts that vary between runs. */
    const data = async () => sorted((await run(`data get ${chest}`)).replace(/^.*block data: /, "").replace(/(, )?[xyz]: \d+/g, "").replace(/Slot: \d+b, /g, "").replace("{, ", "{"));
    /** An unpacked table lands in random slots, so the saved order varies. */
    function sorted(text: string): string {
      return text.replace(/Items: \[(\{count[^\]]*)\]/, (_, items: string) => `Items: [${items.split(/, (?=\{count)/).sort().join(", ")}]`);
    }
    const test = async (condition: string) => /Test passed/.test(await run(`execute ${condition}`));
    const place = async (block: string) => {
      await run("fill 7 79 9 9 82 11 air");
      await run("kill @e[type=item]");
      await run(`setblock ${at} ${block}`);
    };
    const reset = async (main = "air", off = "air") => {
      await run(`tp ${bot} 8.5 80 8.5`); // closes an open screen
      await run(`clear ${bot}`);
      if (main !== "air") await run(`item replace entity ${bot} weapon.mainhand with ${main}`);
      if (off !== "air") await run(`item replace entity ${bot} weapon.offhand with ${off}`);
      await javaTicks(java, 12);
    };
    const use = async () => {
      await run(`player ${bot} look at 8.5 80.5 10.5`);
      await run(`player ${bot} use once`);
      await javaTicks(java, 5);
    };
    /** Open the barrel and read its `open` state; a barrel shows whether the screen opened. */
    const opens = async (main?: string, off?: string) => {
      await reset(main, off);
      await use();
      return test(`if block ${at} barrel[open=true]`);
    };
    const drops = async () => {
      await javaTicks(java, 1);
      const items = await run("execute as @e[type=item] run data get entity @s Item");
      return [...items.matchAll(/id: "minecraft:(\w+)"/g)].map(match => match[1]).sort();
    };

    await run("tick freeze");
    await run("fill 0 78 0 20 78 20 stone");
    await run("fill 6 79 6 10 79 8 stone");
    await run("gamerule minecraft:random_tick_speed 0");
    await java.spawnFakePlayer(bot, [8.5, 80, 8.5]);
    await run(`gamemode survival ${bot}`);

    const lock = `data modify ${chest} lock set value {items:"minecraft:barrier"}`;
    await place('barrel[facing=up]{Items:[{Slot:0b,id:"minecraft:apple",count:1}]}');
    const locked: Record<string, unknown> = results.lock = {};
    locked.absent = [await test(`unless data ${chest} lock`), await data()];
    locked.openUnlocked = await opens();
    await reset();
    locked.set = await run(lock);
    locked.setAgain = await run(lock);
    locked.data = await data();
    locked.opens = {empty: await opens(), stick: await opens("stick"), key: await opens("barrier"), keyOffhand: await opens("air", "barrier"), stickAndKeyOffhand: await opens("stick", "barrier")};
    await run(`gamemode creative ${bot}`);
    locked.creative = await opens();
    await run(`gamemode survival ${bot}`);
    await reset("stone");
    await run(`player ${bot} sneak`);
    await use();
    await run(`player ${bot} unsneak`);
    locked.sneakPlaces = await test("if block 8 80 9 stone");
    await run("setblock 8 80 9 air");
    locked.itemReplace = await run(`item replace ${chest} container.1 with stone`);
    locked.remove = await run(`data remove ${chest} lock`);
    locked.removeAgain = await run(`data remove ${chest} lock`);
    locked.openAfterRemove = await opens();
    await reset();
    await run(lock);
    await run("setblock 8 79 10 hopper");
    await javaTicks(java, 20);
    locked.hopperTakes = (await run("data get block 8 79 10 Items")).includes("minecraft:");
    await place('barrel{lock:{items:"minecraft:barrier"},Items:[{Slot:0b,id:"minecraft:apple",count:1}]}');
    await run(`setblock ${at} air destroy`);
    locked.broken = await drops();

    const loot: Record<string, unknown> = results.lootTable = {};
    const table = (name: string) => `data modify ${chest} LootTable set value "probe:${name}"`;
    const filled = 'barrel[facing=up]{Items:[{Slot:0b,id:"minecraft:apple",count:1}]}';
    await place(filled);
    loot.set = await run(table("two"));
    loot.setAgain = await run(table("two"));
    loot.dataAfterSet = await data();
    loot.dataAfterSecondRead = await data();
    loot.itemsPath = await test(`if data ${chest} Items`);
    loot.opened = await opens();
    await reset();
    loot.dataAfterOpen = await data();
    loot.tableAfterOpen = await test(`if data ${chest} LootTable`);
    for (const [name, commands] of Object.entries({
      ifItems: [`execute if items ${chest} container.* stone`],
      lootInsert: ["loot insert 8 80 10 loot probe:one"],
      appendItems: [`data modify ${chest} Items append value {Slot:3b,id:"minecraft:apple",count:1}`],
      setItems: [`data modify ${chest} Items set value [{Slot:3b,id:"minecraft:apple",count:1}]`],
      removeItems: [`data remove ${chest} Items`],
      removeTable: [`data remove ${chest} LootTable`],
      unknownTable: [`data modify ${chest} LootTable set value "probe:missing"`],
      lock: [lock],
    })) {
      await place("barrel");
      await run(table("two"));
      const replies = [];
      for (const command of commands) replies.push(await run(command));
      loot[name] = [...replies, await data()];
    }
    await place("barrel");
    await run(table("two"));
    // The replaced slot may hold one of the table's items, so the list of items is not compared.
    loot.itemReplace = [await run(`item replace ${chest} container.26 with apple`), await test(`if data ${chest} LootTable`), await test(`if items ${chest} container.* #minecraft:dirt`) || await test(`if items ${chest} container.* stone`)];
    await place("barrel");
    await run(table("two"));
    await run(lock);
    loot.lockedOpen = [await opens(), await data()];
    await place("barrel");
    await run(table("two"));
    await run("setblock 8 79 10 hopper");
    await javaTicks(java, 20);
    loot.hopperUnpacks = !await test(`if data ${chest} LootTable`);
    await place("barrel");
    await run(table("two"));
    await run(`setblock ${at} air destroy`);
    loot.broken = await drops();

    const pot: Record<string, unknown> = results.pot = {};
    const named = 'stick[item_name="Tablet"]';
    const condition = `if data ${chest} item.components{"minecraft:item_name":"Tablet"}`;
    await place("decorated_pot");
    pot.empty = [await data(), await test(`if data ${chest} item`)];
    await reset(named);
    await use();
    pot.inserted = [await data(), await test(condition), (await run(`data get entity ${bot} SelectedItem`)).includes("stick")];
    await reset("stick");
    await use();
    pot.differentItem = await data();
    await reset(`${named} 3`);
    await use();
    await use();
    pot.sameItemTwice = await data();
    await reset();
    await use();
    pot.emptyHand = await data();
    pot.setItem = [await run(`data modify ${chest} item set value {id:"minecraft:apple",count:2}`), await data()];
    pot.itemReplace = [await run(`item replace ${chest} container.0 with dirt 4`), await data()];
    await run(`setblock ${at} air destroy`);
    pot.broken = await drops();
    await place('decorated_pot{item:{id:"minecraft:apple",count:2}}');
    await run("setblock 8 79 10 hopper");
    await javaTicks(java, 24);
    pot.hopperTakes = await data();
    await place('decorated_pot{item:{id:"minecraft:apple",count:2}}');
    pot.table = [await run(table("one")), await data()];
    await reset("stone");
    await use();
    pot.tableInserted = await data();
    await place('decorated_pot{LootTable:"probe:one"}');
    await run(`setblock ${at} air destroy`);
    pot.tableBroken = await drops();
  } finally {
    const output = process.env.JE2BE_BLOCK_NBT_RESULTS;
    if (output) writeFileSync(join(output, "results.java.json"), JSON.stringify(results, null, 2) + "\n");
    await java.stop();
  }
  expect(results).toEqual(JSON.parse(readFileSync(join(here, "results.java.json"), "utf8")));
});
