// 結果にコンポーネントを持つ独自クラフトの、Tier3 での代替（#1044）。結果の4種類の用途（壺の鍵、設置、破壊、食事）を自作の仕掛けで Java に記録し、
// 一覧からの交換に書き直して変換したワールドを BDS の擬似プレイヤーで遊んで比べる。
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar, type ReportWarning } from "@je2be/converter";
import { jsonLines, waitForLog } from "../../packages/bridge/src/poc-kit.ts";
import { craftLines, craftTag, type CraftRecipe } from "./tier3/craft-functions.ts";
import { writeCraftBundle } from "./tier3/craft-bundle.ts";

const packName = "crafts", names = { namespace: "t3", objective: "tmp" };
const material = (item: string, count = 1) => ({ item: `minecraft:${item}`, name: item, count });
const seal = (name: string) => `minecraft:iron_ingot[custom_data={id:"seal.${name}",group:"seal"},item_model="minecraft:ward_armor_trim_smithing_template",item_name="${name} seal"]`;
const recipes: CraftRecipe[] = [
  { id: "moon", label: "moon seal", small: true, materials: [material("amethyst_shard"), material("copper_ingot")], result: seal("moon") },
  { id: "sun", label: "sun seal", small: true, materials: [material("blaze_powder"), material("copper_ingot")], result: seal("sun") },
  { id: "sensor", label: "sensor", small: false, materials: [material("redstone_torch", 3), material("quartz"), material("stone", 3)], result: 'minecraft:comparator[can_place_on={blocks:"minecraft:smooth_stone"}]' },
  // `tool` と `food` は BE で再現できず、付けると要対応が残る。付けずに差として書く。
  { id: "hammer", label: "hammer", small: true, materials: [material("flint"), material("feather")], result: 'minecraft:mace[can_break={blocks:"minecraft:birch_planks"},unbreakable={}]' },
  { id: "stew", label: "hot stew", small: false, materials: [material("baked_potato"), material("beetroot"), material("carrot"), material("fire_charge"), material("bowl")], result: 'minecraft:beetroot_soup[item_name="hot stew"]' },
];
const sealResult = (name: string) => ({ id: "minecraft:iron_ingot", components: {
  "minecraft:custom_data": { id: `seal.${name}`, group: "seal" }, "minecraft:item_model": "minecraft:ward_armor_trim_smithing_template", "minecraft:item_name": `${name} seal`, ...kept } });
/** 除去はランタイムが結果に付けられないので、レシピは要対応に残る（#1640） */
const kept = { "!minecraft:rarity": {} };
const definitions: Record<string, object> = {
  moon: { type: "minecraft:crafting_shapeless", ingredients: ["minecraft:amethyst_shard", "minecraft:copper_ingot"], result: sealResult("moon") },
  sun: { type: "minecraft:crafting_shapeless", ingredients: ["minecraft:blaze_powder", "minecraft:copper_ingot"], result: sealResult("sun") },
  // バニラの比較装置と違う配置にする。同じ配置ではバニラのレシピが選ばれる。
  sensor: { type: "minecraft:crafting_shaped", pattern: ["xxx", " y ", "zzz"], key: { x: "minecraft:redstone_torch", y: "minecraft:quartz", z: "minecraft:stone" },
    result: { id: "minecraft:comparator", components: { "minecraft:can_place_on": { blocks: "minecraft:smooth_stone" }, ...kept } } },
  hammer: { type: "minecraft:crafting_shapeless", ingredients: ["minecraft:flint", "minecraft:feather"], result: { id: "minecraft:mace", components: {
    "minecraft:can_break": { blocks: "minecraft:birch_planks" }, "minecraft:tool": { rules: [{ blocks: "minecraft:birch_planks", speed: 10, correct_for_drops: false }] }, "minecraft:unbreakable": {}, ...kept } } },
  stew: { type: "minecraft:crafting_shaped", pattern: ["v", "wxy", "z"].map(row => row.padEnd(3)), key: { v: "minecraft:baked_potato", w: "minecraft:beetroot", x: "minecraft:fire_charge", y: "minecraft:carrot", z: "minecraft:bowl" },
    result: { id: "minecraft:beetroot_soup", components: { "minecraft:item_name": "hot stew", "minecraft:food": { nutrition: 10, saturation: 1.2, can_always_eat: true }, ...kept } } },
};
/** クラフターの9マス。`null` は空き */
const grids: Record<string, (string | null)[]> = {
  moon: ["amethyst_shard", "copper_ingot"], sun: ["blaze_powder", "copper_ingot"], hammer: ["flint", "feather"],
  sensor: ["redstone_torch", "redstone_torch", "redstone_torch", null, "quartz", null, "stone", "stone", "stone"],
  stew: ["baked_potato", null, null, "beetroot", "fire_charge", "carrot", "bowl"],
};
const original: Record<string, string> = {
  "t3:learn": "$scoreboard players set recipe.$(id) item 1\n$recipe give @a t3:$(id)\n",
  "t3:forget": recipes.map(({ id }) => `recipe take @a t3:${id}\n`).join(""),
  // 途中で入り直したプレイヤーに、進行に応じて教え直す
  "t3:rejoin": recipes.map(({ id }) => `execute if score recipe.${id} item matches 1 run recipe give @s t3:${id}\n`).join(""),
};
const rewritten: Record<string, string> = {
  "t3:learn": "$scoreboard players set recipe.$(id) item 1\n$tag @a add craft.$(id)\n",
  "t3:forget": recipes.map(({ id }) => `tag @a remove ${craftTag(id)}\n`).join(""),
  "t3:rejoin": recipes.map(({ id }) => `execute if score recipe.${id} item matches 1 run tag @s add ${craftTag(id)}\n`).join(""),
};
const readers: Record<string, string> = {
  ...Object.fromEntries(recipes.map(({ id }) => [`t3:find_${id}`, `function t3:learn {id:"${id}"}\n`])),
  "t3:check": [
    "scoreboard players set seals tmp 0",
    ...["moon", "sun"].map(name => `execute as @e[tag=pot.${name}] at @s if data block ~ ~ ~ item.components{"minecraft:item_name":"${name} seal"} run scoreboard players add seals tmp 1`),
    "execute if score seals tmp matches 2 run setblock 8 -60 8 gold_block", ""].join("\n"),
  "t3:eaten": "advancement revoke @s only t3:eat\nscoreboard players add @s eaten 1\neffect give @s fire_resistance 180 4 false\n",
};
const eat = { criteria: { eat: { trigger: "minecraft:consume_item", conditions: { item: { items: ["minecraft:beetroot_soup"], components: { "minecraft:item_name": "hot stew" } } } } }, rewards: { function: "t3:eaten" } };
const functionPath = (id: string) => `data/${id.split(":")[0]}/function/${id.split(":")[1]}.mcfunction`;
const write = (file: string, body: string | object) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body)); };

const table = [4, -60, 4], pots = { moon: [8, -60, 4], sun: [10, -60, 4] }, stone = [14, -60, 4], smooth = [16, -60, 4], birch = [20, -60, 4], oak = [22, -60, 4];
const at = (pos: number[]) => pos.join(" ");
type Progress = { seals: number[]; gate: boolean; placed: Record<string, boolean>; broken: Record<string, boolean>; eaten: number; resistance: boolean };

async function recordJava(java: JavaServer, source: string) {
  const run = (command: string) => java.exec(command);
  const passes = async (condition: string) => (await run(`execute if ${condition}`)).includes("Test passed");
  const score = async (holder: string, objective: string) => Number(/has (-?\d+)/.exec(await run(`scoreboard players get ${holder} ${objective}`))?.[1] ?? 0);
  for (const objective of ["tmp", "item", "eaten"]) await run(`scoreboard objectives add ${objective} dummy`);
  // 変換後のワールドで湧いたモブが擬似プレイヤーを倒すと、その後の操作がすべて届かなくなる（#1262）。
  for (const command of ["gamerule spawn_mobs false", "gamerule limited_crafting true", "gamerule block_drops false", "difficulty easy", `setblock ${at(table)} crafting_table`, `setblock ${at(pots.moon)} decorated_pot`, `setblock ${at(pots.sun)} decorated_pot`,
    `setblock ${at(stone)} stone`, `setblock ${at(smooth)} smooth_stone`, `setblock ${at(birch)} birch_planks`, `setblock ${at(oak)} oak_planks`,
    ...Object.entries(pots).map(([name, pos]) => `summon marker ${pos[0]! + 0.5} ${pos[1]} ${pos[2]! + 0.5} {Tags:["pot.${name}"]}`)]) await run(command);
  await java.dump({});
  cpSync(java.worldDirectory, source, { recursive: true });

  // 結果のアイテムは、Java のクラフターに作らせる。
  const ids = Object.keys(grids);
  for (const [index, id] of ids.entries()) for (const [short, x] of [[false, 2 * index], [true, 2 * index + 20]] as const) {
    await run(`setblock ${x} -60 20 crafter[orientation=south_up]`);
    await run(`setblock ${x} -60 21 chest`);
    const last = grids[id]!.findLastIndex(Boolean);
    for (const [slot, item] of grids[id]!.entries()) if (item && !(short && slot === last)) await run(`item replace block ${x} -60 20 container.${slot} with ${item}`);
    await run(`setblock ${x} -59 20 redstone_block`);
  }
  for (const index of ids.keys()) await expect.poll(() => passes(`items block ${2 * index} -60 21 container.* *`), { timeout: 10_000 }).toBe(true);
  for (const index of ids.keys()) expect(await passes(`items block ${2 * index + 20} -60 21 container.* *`)).toBe(false);

  const bot = "P1";
  const player = await java.spawnFakePlayer(bot, [9.5, -60, 6.5]);
  await run(`gamemode adventure ${bot}`);
  const hold = (id: string) => run(`item replace entity ${bot} weapon.mainhand from block ${2 * ids.indexOf(id)} -60 21 container.0`);
  const use = async (pos: number[], stand: [number, number, number], top: boolean) => {
    await java.moveFakePlayer(bot, stand);
    await java.rightClickFakePlayer(bot, [pos[0]! + 0.5, pos[1]! + (top ? 1 : 0.5), pos[2]! + 0.5]);
    await new Promise(resolve => setTimeout(resolve, 300));
  };
  const check = async () => { await run("function t3:check"); return score("seals", "tmp"); };
  const seals: number[] = [];
  await run(`item replace entity ${bot} weapon.mainhand with iron_ingot`);
  await use(pots.moon, [8.5, -60, 6.5], false);
  expect(await passes(`data block ${at(pots.moon)} item`)).toBe(true);
  seals.push(await check());
  await run(`setblock ${at(pots.moon)} air`); await run(`setblock ${at(pots.moon)} decorated_pot`);
  for (const [name, pos] of Object.entries(pots)) { await hold(name); await use(pos, [pos[0]! + 0.5, -60, 6.5], false); seals.push(await check()); }

  const placed: Progress["placed"] = {}, broken: Progress["broken"] = {};
  for (const [name, pos] of Object.entries({ stone, smooth })) {
    await hold("sensor"); await use(pos, [pos[0]! + 0.5, -60, 6.5], true);
    placed[name] = await passes(`block ${pos[0]} -59 ${pos[2]} comparator`);
  }
  await hold("hammer");
  for (const [name, pos] of Object.entries({ birch, oak })) {
    await java.moveFakePlayer(bot, [pos[0]! + 0.5, -60, 6.5]);
    await run(`player ${bot} look at ${pos[0]! + 0.5} -59.5 ${pos[2]! + 0.5}`);
    await run(`player ${bot} attack continuous`);
    // 壊せない方は、壊せる方にかかる時間（素手でも3秒）より長く待つ。
    const deadline = Date.now() + 5_000;
    do broken[name] = await passes(`block ${at(pos)} air`); while (!broken[name] && Date.now() < deadline);
    await run(`player ${bot} stop`);
  }
  // 満腹のまま食べる
  await hold("stew");
  await run(`player ${bot} look at ${birch[0]! + 0.5} -50 6.5`);
  expect(await run(`data get entity ${bot} foodLevel`)).toContain("20");
  await run(`player ${bot} use continuous`);
  await expect.poll(() => score(bot, "eaten"), { timeout: 10_000 }).toBe(1);
  await run(`player ${bot} stop`);
  const progress: Progress = { seals, gate: await passes("block 8 -60 8 gold_block"), placed, broken, eaten: await score(bot, "eaten"), resistance: await passes(`entity @a[name=${bot},nbt={active_effects:[{id:"minecraft:fire_resistance"}]}]`) };

  // 書き直した関数も Java で動かす。結果はクラフターと同じで、足りない・未解放・剥奪後は何も変わらない。
  const pack = join(java.worldDirectory, "datapacks", packName);
  for (const id of Object.keys(definitions)) rmSync(join(pack, `data/t3/recipe/${id}.json`));
  for (const [id, body] of Object.entries({ ...rewritten, ...Object.fromEntries(recipes.map(recipe => [`t3:craft/${recipe.id}`, craftLines(names, recipe).join("\n") + "\n"])) })) write(join(pack, functionPath(id)), body);
  await run("reload");
  const inventory = async () => ((await java.dump({ players: [player] })).players![player] as { Inventory: { id: string; count: number; components?: Record<string, unknown> }[] }).Inventory.map(({ id, count, components }) => ({ id, count, ...(components && { components }) }));
  const made: Record<string, unknown> = {};
  for (const recipe of recipes) {
    const craft = () => run(`execute as ${bot} run function t3:craft/${recipe.id}`);
    const give = async (list = recipe.materials) => { await run(`clear ${bot}`); for (const { item, count } of list) await run(`give ${bot} ${item} ${count}`); };
    await run("function t3:forget");
    await give(); const full = await inventory();
    await craft(); expect(await inventory(), `${recipe.id} before unlocking`).toEqual(full);
    await run(`function t3:learn {id:"${recipe.id}"}`);
    await give(recipe.materials.slice(0, -1)); const short = await inventory();
    await craft(); expect(await inventory(), `${recipe.id} short of material`).toEqual(short);
    await give(); await craft(); await craft();
    const got = await inventory();
    await hold(recipe.id);
    await run(`clear ${bot}`); await hold(recipe.id);
    const [crafted] = await inventory();
    for (const lost of ["minecraft:tool", "minecraft:food", "!minecraft:rarity"]) delete crafted!.components?.[lost];
    expect(got, recipe.id).toEqual([crafted]);
    made[recipe.id] = got;
  }
  return progress;
}

/** ランタイムのパックの中で、擬似プレイヤーに操作させる。フォームの返事だけは差し替える（擬似プレイヤーは答えられない）。 */
const probe = `
import { Direction, EquipmentSlot, GameMode, ItemStack, system, world } from "@minecraft/server";
import { LookDuration, spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { ActionFormData } from "@minecraft/server-ui";
import { session } from "./main.js";
const recipes = ${JSON.stringify(recipes)};
const spots = ${JSON.stringify({ table, pots, stone, smooth, birch, oak })};
const pos = ([x, y, z]) => ({x, y, z});
const out = value => console.warn("CRAFT " + JSON.stringify(value));
const forms = []; let answer;
const button = ActionFormData.prototype.button;
ActionFormData.prototype.button = function (label, icon) { (this.labels ??= []).push(label); return button.call(this, label, icon); };
ActionFormData.prototype.show = function (player) { const labels = this.labels ?? []; forms.push({player: player.name, labels}); return answer(player, labels); };
const cancel = async () => ({canceled: true});
const choose = label => async (player, labels) => ({canceled: false, selection: labels.findIndex(one => one.startsWith(label))});
answer = cancel;
const dim = () => world.getDimension("overworld");
const call = (id, player) => session.rewriteHost.runFunction(id, {...(player && {executor: player.id}), position: player ? [player.location.x, player.location.y, player.location.z] : [0, -60, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"});
const learn = id => call("t3:find_" + id);
const bag = player => { const c = player.getComponent("minecraft:inventory").container; return Array.from({length: c.size}, (_, i) => c.getItem(i)).filter(Boolean); };
const counts = player => Object.fromEntries(bag(player).reduce((all, s) => all.set(s.typeId + (s.nameTag ? "|" + s.nameTag : ""), (all.get(s.typeId + (s.nameTag ? "|" + s.nameTag : "")) ?? 0) + s.amount), new Map()));
const give = (player, list) => { player.getComponent("minecraft:inventory").container.clearAll(); for (const {item, count} of list) player.getComponent("minecraft:inventory").container.addItem(new ItemStack(item, count)); };
const score = (holder, objective) => session.state.scores.get(holder, objective) ?? 0;
const block = p => dim().getBlock(pos(p)).typeId;
const players = {};
const until = async (done, ticks) => { for (let i = 0; i < ticks && !done(); i++) await system.waitTicks(1); };
// interactWithBlock は playerInteractWithBlock を起こさない（#589）。
// 擬似プレイヤーの操作は、前の操作から8 tick 後では届かなかった。20 tick 空ける。
const acted = new Map();
const ready = async (...all) => { await until(() => all.every(p => system.currentTick - (acted.get(p.id) ?? -20) >= 20), 20); for (const p of all) acted.set(p.id, system.currentTick); };
// 届いた操作と、倒されたプレイヤー（操作が届かなくなる）を記録する。
const arrivals = new Map(), deaths = new Map();
const arrive = player => arrivals.set(player.id, (arrivals.get(player.id) ?? 0) + 1);
world.beforeEvents.playerInteractWithBlock.subscribe(({player}) => { arrive(player); });
world.afterEvents.itemUse.subscribe(({source}) => arrive(source));
world.afterEvents.entityDie.subscribe(({deadEntity, damageSource}) => deaths.set(deadEntity.id, damageSource.cause + " " + damageSource.damagingEntity?.typeId), {entityTypes: ["minecraft:player"]});
const state = p => p.isValid ? JSON.stringify({name: p.name, tick: system.currentTick, died: deaths.get(p.id), health: p.getComponent("minecraft:health")?.currentValue, at: p.location, slot: p.selectedSlotIndex, items: counts(p)}) : "left the game";
/** 全員に操作させ、届いたことを確かめる。届かなかった人だけ、間隔を空けてやり直す */
async function act(all, operate) {
  const before = new Map(all.map(p => [p, arrivals.get(p.id) ?? 0]));
  const missing = () => all.filter(p => (arrivals.get(p.id) ?? 0) === before.get(p));
  for (let tries = 1; missing().length; tries++) {
    const rest = missing(), dead = rest.find(p => deaths.has(p.id));
    if (dead || tries > 5) throw Error("operation did not arrive: " + rest.map(state).join(" "));
    if (tries > 1) out({retry: tries, players: rest.map(state)});
    await ready(...rest);
    for (const p of rest) operate(p);
    await until(() => !missing().length, 10);
  }
}
const touch = player => player.useItemOnBlock(new ItemStack("minecraft:stick"), pos(spots.table), Direction.South);
async function spawn(name) {
  const p = spawnSimulatedPlayer({x: 4.5, y: -60, z: 6.5, dimension: dim()}, name, GameMode.Adventure);
  await system.waitTicks(5);
  return players[name] = p;
}
/** 手持ちを空けたスロットで作業台を使い、フォームの返事まで待つ */
async function craft(player, label, reply = choose(label)) {
  answer = reply; player.teleport({x: 4.5, y: -60, z: 6.5}); player.selectedSlotIndex = 8;
  await system.waitTicks(2);
  const before = forms.length;
  await act([player], touch);
  await system.waitTicks(6);
  answer = cancel;
  return forms.slice(before);
}
const select = (player, match) => { const c = player.getComponent("minecraft:inventory").container; for (let i = 0; i < c.size; i++) { const s = c.getItem(i); if (s && match(s)) { if (i) c.swapItems(i, 0, c); player.selectedSlotIndex = 0; return true; } } return false; };
const steps = {
  async crafts() {
    const p = await spawn("P1");
    const result = {};
    for (const recipe of recipes) {
      const one = result[recipe.id] = {};
      call("t3:forget"); give(p, recipe.materials); await system.waitTicks(2);
      one.locked = {forms: await craft(p, recipe.label), left: counts(p)};
      learn(recipe.id); await system.waitTicks(3);
      give(p, recipe.materials.slice(0, -1));
      one.short = {forms: await craft(p, recipe.label), left: counts(p)};
      give(p, recipe.materials);
      one.made = {forms: await craft(p, recipe.label), left: counts(p)};
      one.again = {left: (await craft(p, recipe.label), counts(p))};
      call("t3:forget"); give(p, recipe.materials);
      one.taken = {forms: await craft(p, recipe.label), left: counts(p)};
    }
    out({step: "crafts", result});
  },
  async use() {
    const p = players.P1, result = {seals: [], placed: {}, broken: {}};
    for (const {id} of recipes) learn(id);
    await system.waitTicks(3);
    const make = async id => { const r = recipes.find(one => one.id === id); give(p, r.materials); await craft(p, r.label); };
    const use = async (p1, top) => { p.teleport({x: p1[0] + .5, y: -60, z: 6.5}); p.lookAtBlock(pos(p1), LookDuration.Instant); await system.waitTicks(3); await act([p], () => p.useItemInSlotOnBlock(0, pos(p1), top ? Direction.Up : Direction.South, {x: .5, y: top ? 1 : .5, z: top ? .5 : 1})); await system.waitTicks(5); };
    const check = () => { call("t3:check"); return score("seals", "tmp"); };
    give(p, [{item: "minecraft:iron_ingot", count: 1}]); p.selectedSlotIndex = 0; await use(spots.pots.moon, false);
    result.seals.push(check());
    dim().runCommand("setblock " + spots.pots.moon.join(" ") + " air"); dim().runCommand("setblock " + spots.pots.moon.join(" ") + " decorated_pot"); await system.waitTicks(2);
    for (const name of ["moon", "sun"]) { await make(name); select(p, s => s.typeId === "minecraft:iron_ingot"); await use(spots.pots[name], false); result.seals.push(check()); }
    result.gate = block([8, -60, 8]) === "minecraft:gold_block";
    for (const name of ["stone", "smooth"]) { await make("sensor"); select(p, s => s.typeId === "minecraft:comparator"); await use(spots[name], true); result.placed[name] = block([spots[name][0], -59, spots[name][2]]).includes("comparator"); }
    await make("hammer"); select(p, s => s.typeId === "minecraft:mace");
    for (const name of ["birch", "oak"]) { p.teleport({x: spots[name][0] + .5, y: -60, z: 6.5}); p.lookAtBlock(pos(spots[name]), LookDuration.Continuous); await system.waitTicks(3); p.breakBlock(pos(spots[name]), Direction.South); await until(() => block(spots[name]) === "minecraft:air", 120); p.stopBreakingBlock(); result.broken[name] = block(spots[name]) === "minecraft:air"; }
    const [hammer] = bag(p); out({step: "hammer", result: {unbreakable: hammer?.getComponent("minecraft:durability")?.unbreakable, left: counts(p)}});
    await make("stew"); select(p, s => s.typeId === "minecraft:beetroot_soup");
    const hunger = p.getComponent("minecraft:player.hunger"), before = hunger.currentValue;
    await system.waitTicks(8);
    const held = hunger.currentValue; let accepted;
    await act([p], () => { accepted = p.useItemInSlot(0); });
    await until(() => score(p.name, "eaten"), 60); p.stopUsingItem(); await system.waitTicks(2);
    result.eaten = score(p.name, "eaten"); result.resistance = !!p.getEffect("fire_resistance");
    out({step: "eat", result: {before, held, accepted, left: counts(p)}});
    out({step: "use", result});
  },
  async players() {
    const a = players.P1, b = await spawn("P2"), result = {};
    const moon = recipes[0];
    // 後から来た P2 は、教え直すまで作れない。
    give(a, moon.materials); give(b, moon.materials);
    result.newcomer = {forms: await craft(b, moon.label), left: counts(b)};
    call("t3:rejoin", b); await system.waitTicks(2);
    // 2人が同じ tick に選ぶ。材料と結果は、それぞれの持ち物で動く。
    const replies = []; answer = () => new Promise(resolve => replies.push(resolve));
    for (const p of [a, b]) { p.teleport({x: 4.5, y: -60, z: 6.5}); p.selectedSlotIndex = 8; }
    await system.waitTicks(2); await act([a, b], touch);
    await system.waitTicks(4);
    // 連打しても、開いている一覧は1人1つ。
    const opened = forms.length; for (let i = 0; i < 3; i++) await act([a], touch); await system.waitTicks(4);
    result.mashed = forms.length - opened;
    for (const reply of replies) reply({canceled: false, selection: 0});
    await system.waitTicks(4); answer = cancel;
    result.together = [counts(a), counts(b)];
    // 一覧を開いている間に、材料を失う・剥奪される・離れる・退出する
    const during = async (p, change) => { give(p, moon.materials); await system.waitTicks(1); let reply; const opened = await craft(p, "", () => new Promise(resolve => { reply = resolve; })); if (!reply) throw Error("the list did not open: " + JSON.stringify(opened) + " " + state(p)); await change(); reply({canceled: false, selection: 0}); await system.waitTicks(2); return p.isValid ? counts(p) : "left"; };
    result.lost = await during(a, () => give(a, moon.materials.slice(1)));
    result.revoked = await during(a, () => { call("t3:forget"); });
    learn("moon"); await system.waitTicks(3);
    result.away = await during(a, () => a.teleport({x: 30.5, y: -60, z: 30.5}));
    result.canceled = (give(a, moon.materials), await craft(a, "", cancel), counts(a));
    // 持ち物がいっぱいなら、あふれた分は足元に落ちる。近くにいるほかのプレイヤーも拾えるので、P2 は離しておく。
    b.teleport({x: 30.5, y: -60, z: 30.5});
    const sweep = () => { for (const e of dim().getEntities({type: "minecraft:item"})) e.remove(); };
    sweep();
    give(a, [...moon.materials.map(m => ({...m, count: 2}))]); const c = a.getComponent("minecraft:inventory").container; for (let i = 0; i < c.size; i++) if (!c.getItem(i)) c.setItem(i, new ItemStack("minecraft:wooden_sword"));
    a.teleport({x: 4.5, y: -60, z: 6.5});
    await craft(a, moon.label);
    const dropped = dim().getEntities({type: "minecraft:item"}).map(e => e.getComponent("minecraft:item").itemStack).filter(s => s.typeId === "minecraft:iron_ingot");
    result.full = {dropped: dropped.map(s => s.nameTag), copper: counts(a)["minecraft:copper_ingot"], held: counts(a)["minecraft:iron_ingot|moon seal"] ?? 0};
    sweep();
    // 作業台のない場所では、2x2 のレシピだけを材料から開ける。
    give(a, moon.materials); a.teleport({x: 12.5, y: -60, z: 20.5}); a.selectedSlotIndex = 0; a.lookAtLocation({x: 12.5, y: -50, z: 20.5}, LookDuration.Instant); await system.waitTicks(3);
    const before = forms.length; answer = choose(moon.label); await act([a], () => a.useItemInSlot(0)); await system.waitTicks(5); answer = cancel;
    result.hand = {labels: forms.slice(before).map(f => f.labels.map(l => l.split("\\n")[0])), left: counts(a)};
    // 一覧を開いたまま退出しても、ほかのプレイヤーと次の処理は続く。
    result.left = await during(b, async () => { b.disconnect(); await system.waitTicks(2); });
    result.after = (give(a, moon.materials), await craft(a, moon.label), counts(a));
    out({step: "players", result});
  },
  async vanilla() {
    const p = players.P1, result = {};
    const recipe = async (verb, id) => { await system.waitTicks(2); return p.runCommand("recipe " + verb + " @s minecraft:" + id).successCount; };
    // 覚えたバニラのレシピは、次に持ち物が変わったときに忘れる。持ち物が変わらなければ残る（対照）。
    give(p, []); await system.waitTicks(5);
    result.kept = [await recipe("give", "wind_charge"), await recipe("take", "wind_charge")];
    result.forgotten = [await recipe("give", "wind_charge")]; give(p, [{item: "minecraft:breeze_rod", count: 1}]); await system.waitTicks(3);
    result.forgotten.push(await recipe("take", "wind_charge"));
    out({step: "vanilla", result});
  },
  async restarted() {
    const p = await spawn("P1"), moon = recipes[0];
    give(p, moon.materials); await system.waitTicks(2);
    // 再起動した後の擬似プレイヤーは新しい個体で、タグを持たない。進行のスコアから教え直す。
    call("t3:rejoin", p); await system.waitTicks(2);
    out({step: "restarted", result: {forms: await craft(p, moon.label), left: counts(p)}});
  },
};
system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
  if (id !== "probe:craft") return;
  try { while (!session) await system.waitTicks(1); await steps[message](); out({done: message}); } catch (e) { out({error: message + ": " + e + e.stack}); }
});
`;

it("reaches the same progress as Java by choosing a learned recipe from a list", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === "26.3")!);
  const work = mkdtempSync(join(paths.servers, "tier3-craft-list-"));
  const pack = join(work, packName), source = join(work, "java"), rewrites = join(work, "rewrites");
  const convert = (out: string, bundle?: string) => {
    execFileSync(process.execPath, ["packages/converter/src/cli.ts", "convert", source, "--out", out, ...(bundle ? ["--rewrites", bundle] : [])], { cwd: join(import.meta.dirname, "../.."), stdio: "pipe", timeout: 180_000 });
    return JSON.parse(readFileSync(out + ".report.json", "utf8")) as { warnings: ReportWarning[]; rewrites?: { status: string; reason: string }[] };
  };
  let bds: BedrockServer | undefined;
  try {
    write(join(pack, "pack.mcmeta"), { pack: { description: "", min_format: 101, max_format: 999 } });
    for (const [id, recipe] of Object.entries(definitions)) write(join(pack, `data/t3/recipe/${id}.json`), recipe);
    for (const [id, body] of Object.entries({ ...original, ...readers })) write(join(pack, functionPath(id)), body);
    write(join(pack, "data/t3/advancement/eat.json"), eat);
    const java = await JavaServer.startCarpet({ datapacks: [pack] });
    let expected: Progress;
    try { expected = await recordJava(java, source); } finally { await java.stop(); }
    expect(expected).toEqual({ seals: [0, 1, 2], gate: true, placed: { stone: false, smooth: true }, broken: { birch: true, oak: false }, eaten: 1, resistance: true });

    const before = convert(join(work, "before"));
    const actions = before.warnings.filter(({ severity }) => severity === "action");
    expect(actions.map(({ code }) => code).sort()).toEqual([...recipes.flatMap(() => ["DP_RECIPE_UNCONVERTED", "DP_RECIPE_UNCONVERTED"]), "DP_RECIPE_UNCONVERTED", ...recipes.map(() => "DP_RECIPE_UNSUPPORTED")]);
    writeCraftBundle(rewrites, { world: source, pack: packName, names, recipes, foods: [{ item: "minecraft:beetroot_soup", name: "hot stew" }], functions: rewritten,
      definitions: Object.keys(definitions).map(id => `data/t3/recipe/${id}.json`), warnings: before.warnings, differences: ["一覧から選ぶ"], verification: { scenario: "tier3-craft-list", runs: 3, converter: "fixture" } });
    const out = join(work, "bedrock"), report = convert(out, rewrites);
    expect(report.rewrites).toEqual([expect.objectContaining({ status: "adopted" })]);
    expect(report.warnings.filter(({ severity }) => severity === "action")).toEqual([]);

    const init = join(out, "behavior_packs/je2be_init"), manifestFile = join(init, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestFile, "utf8")) as { dependencies: object[]; modules: { type: string; entry: string }[] };
    const script = manifest.modules.find(({ type }) => type === "script")!;
    write(join(init, "scripts/probe.js"), `import ${JSON.stringify("./" + script.entry.replace("scripts/", ""))};\n${probe}`);
    script.entry = "scripts/probe.js";
    manifest.dependencies.push({ module_name: "@minecraft/server-gametest", version: "1.0.0-beta" });
    write(manifestFile, manifest);
    bds = await BedrockServer.start({ world: out, worldSettings: "preserve", betaApis: true });
    const play = async (step: string) => {
      const log = bds!.log, from = log.length;
      bds!.console(`scriptevent probe:craft ${step}`);
      const line = await waitForLog(log, one => one.includes(`CRAFT {"done":"${step}"`) || one.includes('CRAFT {"error"'), 120_000, from);
      const lines = jsonLines(log, "CRAFT", from);
      if (process.env.JE2BE_SHOW) console.log(step, JSON.stringify(lines, null, 1));
      // ほかの段階も流し、どこまで動くかを一度に見る。
      expect.soft(line).not.toContain('"error"');
      return Object.fromEntries(lines.filter(one => one.step).map(one => [one.step, one.result ?? one])) as Record<string, any>;
    };
    await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "world initialization");
    const shown: Record<string, unknown> = {};
    for (const step of ["crafts", "use", "players", "vanilla"]) Object.assign(shown, await play(step));
    bds = await bds.restart();
    await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "world initialization").catch(() => "");
    Object.assign(shown, await play("restarted"));
    const bag = (recipe: CraftRecipe, list = recipe.materials) => Object.fromEntries(list.map(({ item, count }) => [item, count]));
    const result = { moon: "minecraft:iron_ingot|moon seal", sun: "minecraft:iron_ingot|sun seal", sensor: "minecraft:comparator", hammer: "minecraft:mace", stew: "minecraft:beetroot_soup|hot stew" } as Record<string, string>;
    const form = (recipe: CraftRecipe, missing: boolean) => [{ player: "P1", labels: [`${recipe.label}${missing ? "（材料不足）" : ""}\n${recipe.materials.map(({ name, count }, index) =>
      `${name} ${missing && index === recipe.materials.length - 1 ? 0 : count}/${count}`).join("  ")}`] }];
    expect.soft(shown.crafts).toEqual(Object.fromEntries(recipes.map(recipe => [recipe.id, {
      locked: { forms: [], left: bag(recipe) },
      short: { forms: form(recipe, true), left: bag(recipe, recipe.materials.slice(0, -1)) },
      made: { forms: form(recipe, false), left: { [result[recipe.id]!]: 1 } },
      again: { left: { [result[recipe.id]!]: 1 } },
      taken: { forms: [], left: bag(recipe) },
    }])));
    expect.soft(shown.use).toEqual(expected);
    expect.soft(shown.hammer).toEqual({ unbreakable: true, left: { "minecraft:mace": 1 } });
    expect.soft(shown.eat).toEqual({ before: 20, held: 19, accepted: true, left: { "minecraft:bowl": 1 } });
    const moon = recipes[0]!, full = bag(moon), made = { [result.moon!]: 1 };
    expect.soft(shown.players).toEqual({
      newcomer: { forms: [], left: full }, mashed: 0, together: [made, made],
      lost: { "minecraft:copper_ingot": 1 }, revoked: full, away: full, canceled: full,
      full: { dropped: ["moon seal"], copper: 1, held: 0 }, hand: { labels: [["moon seal"]], left: made }, left: "left", after: made,
    });
    expect.soft(shown.vanilla).toEqual({ kept: [1, 1], forgotten: [1, 0] });
    expect.soft(shown.restarted).toEqual({ forms: [expect.objectContaining({ player: "P1" })], left: made });
  } finally {
    await bds?.stop();
    rmSync(work, { recursive: true, force: true });
  }
}, 400_000);
