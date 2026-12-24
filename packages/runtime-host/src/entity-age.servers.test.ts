// #970: what the scenario datapack/entity-age cannot wait for. Saved counters stand for minutes that already passed.
import {cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {expect, it} from "vitest";
import {CommandParser, toCommandIR, type CommandTreeNode} from "@je2be/core";
import {BedrockServer, jsonLines, paths} from "@je2be/bridge";
import {layFloorSource} from "../../bridge/src/poc-kit.ts";
import {SCRIPT_API_VERSION} from "@je2be/converter";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const ir = (line: string) => { const parsed = parser.parse(line); if (!parsed.ok) throw Error(parsed.error.message); return toCommandIR(line, parsed.nodes); };
const lines = {
  objective: "scoreboard objectives add age dummy", score: "scoreboard players set @e[tag=kept] age 7",
  moved: "execute store result score #moved age run scoreboard players get @e[tag=kept,limit=1] age",
  ...Object.fromEntries(["kept", "unknown", "ended", "counted", "baby", "grown", "fed"].map(tag => [`read ${tag}`, `data get entity @e[tag=${tag},limit=1] Age`])),
  extend: "data modify entity @e[tag=unknown,limit=1] Age set value 100s", count: "data modify entity @e[tag=counted,limit=1] Age set value -3000s",
  ...Object.fromEntries(["hoglin", "piglin", "strider", "zombie", "cow"].map(type => [`summon ${type}`, `summon ${type} 8.5 100 24.5`])), "summon nbt": "summon strider 8.5 100 24.5 {NoAI:1b}",
};

const observer = `
import {ItemStack, system, world} from "@minecraft/server";
import {session} from "./main.js";
${layFloorSource}
const lines = JSON.parse(${JSON.stringify(JSON.stringify(Object.fromEntries(Object.entries(lines).map(([name, line]) => [name, ir(line)])), (_, value) => value instanceof Map ? {map: [...value]} : value))}, (_, value) => Array.isArray(value?.map) ? new Map(value.map) : value);
const wait = ticks => new Promise(resolve => system.runTimeout(resolve, ticks));
const out = (kind, row) => console.warn("AGE_TEST " + JSON.stringify({kind, ...row}));
const run = name => { const {core} = session.execute(lines[name]); return core?.success ? core.result : core?.error ?? "not executed"; };
const dim = () => world.getDimension("overworld");
const one = tag => dim().getEntities({tags: [tag]});
const item = (tag, x, age) => {
  const entity = dim().spawnItem(new ItemStack("minecraft:stick", 3), {x, y: 91, z: 4.5});
  entity.clearVelocity(); entity.addTag(tag); entity.nameTag = tag;
  if (age) entity.setDynamicProperty("je2be:item_age", JSON.stringify(age));
  return entity.id;
};
const mob = (tag, x, age) => {
  const entity = dim().spawnEntity("minecraft:cow", {x, y: 91, z: 10.5});
  entity.addTag(tag); entity.triggerEvent("minecraft:entity_born");
  entity.setDynamicProperty("je2be:mob_age", JSON.stringify(age));
  return entity;
};
const isBaby = tag => one(tag).map(entity => !!entity.getComponent("minecraft:is_baby"));
async function first() {
  await layFloor(dim(), "fill 0 90 0 24 90 16 stone");
  out("objective", {result: run("objective")});
  const kept = item("kept", 2.5, [5780, -32768, true]);
  one("kept")[0].setDynamicProperty("je2be:pickup_delay", 32767);
  const unknown = item("unknown", 6.5, [null, null, false]);
  const ended = item("ended", 10.5, [5990, 5990, true]);
  item("counted", 14.5);
  out("count", {result: run("count"), score: run("score"), unknown: run("read unknown"), ended: run("read ended")});
  const mobs = {baby: mob("baby", 4.5, [-5000, 23990]), fed: mob("fed", 12.5, [-5000, 100]), grown: mob("grown", 8.5, [-12, 100])};
  run("read baby"); run("read fed"); run("read grown"); // Loaded entities restore their counters by event.
  await wait(1);
  out("same id", {unknown: one("unknown")[0]?.id === unknown});
  out("extend", {result: run("extend")});
  await wait(2);
  out("extended", {count: one("unknown").length, moved: one("unknown")[0]?.id !== unknown, age: run("read unknown")});
  mobs.baby.triggerEvent("minecraft:ageable_grow_up"); mobs.fed.triggerEvent("minecraft:ageable_grow_up");
  await wait(5);
  out("mobs", {baby: isBaby("baby"), fed: isBaby("fed"), grown: isBaby("grown"), babyAge: run("read baby"), fedAge: run("read fed")});
  await wait(40);
  const copy = one("kept")[0];
  out("kept", {count: one("kept").length, moved: copy?.id !== kept, amount: copy?.getComponent("minecraft:item").itemStack.amount, name: copy?.nameTag, delay: copy?.getDynamicProperty("je2be:pickup_delay"),
    age: run("read kept"), score: run("moved"), native: world.scoreboard.getObjective("age").getScore(copy), old: session.state.scores.get(kept, "age") ?? null});
  out("ended", {count: one("ended").length, id: ended !== undefined});
  out("grown", {baby: isBaby("grown"), age: run("read grown")});
}
// Java's chances for a summon without NBT (#1029, poc/baby-spawn).
async function summoned() {
  const rows = {};
  for (const name of Object.keys(lines).filter(name => name.startsWith("summon "))) {
    const known = new Set(dim().getEntities().map(entity => entity.id));
    const errors = [];
    for (let i = 0; i < 150; i++) { const result = run(name); if (result !== 1) errors.push(result); }
    await wait(2); // Written ages reach the components.
    const all = dim().getEntities().filter(entity => !known.has(entity.id));
    const riding = all.filter(entity => entity.getComponent("minecraft:riding"));
    const baby = entity => !!entity.getComponent("minecraft:is_baby");
    rows[name] = {errors, count: all.length - riding.length, babies: all.filter(entity => baby(entity) && !riding.includes(entity)).length, riders: riding.length};
    for (const entity of all) entity.remove();
  }
  out("summoned", rows);
}
async function second() {
  while (!one("counted").length || !one("baby").length) await wait(1);
  out("restarted", {counted: run("read counted"), kept: run("read kept"), baby: run("read baby"), isBaby: isBaby("baby")});
}
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "test:age") return;
  (async () => {
    while (!session) await wait(1);
    await (message === "first" ? first() : second());
    if (message === "second") await summoned();
    if (message === "first") out("before stop", {counted: run("read counted"), baby: run("read baby")});
    out("done", {});
  })().catch(error => out("error", {error: String(error) + error.stack}));
});`;

/** A pack of the runtime with a script that observes it. */
function runtimePack(prefix: string, script: string): {dir: string; pack: string} {
  const dir = mkdtempSync(join(paths.servers, prefix)), pack = join(dir, "pack");
  mkdirSync(join(pack, "scripts"), {recursive: true});
  cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
  writeFileSync(join(pack, "scripts/data.js"), "export const objectives = []; export const entities = [];\n");
  writeFileSync(join(pack, "scripts/storage.js"), "export const storage = [];\n");
  writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks = {schemaVersion: 1, packs: []};\n");
  writeFileSync(join(pack, "scripts/observer.js"), script);
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({format_version: 2,
    header: {name: "entity age test", description: "#970", uuid: "b0b0e2f3-4f1c-4d8d-9c3c-0d6d7f1f9701", version: [0, 1, 0], min_engine_version: [1, 26, 70]},
    modules: [{type: "script", language: "javascript", uuid: "b0b0e2f3-4f1c-4d8d-9c3c-0d6d7f1f9702", version: [0, 1, 0], entry: "scripts/observer.js"}],
    dependencies: [{module_name: "@minecraft/server-ui", version: "2.0.0"}, {module_name: "@minecraft/server", version: SCRIPT_API_VERSION}]}));
  return {dir, pack};
}

it("extends, ends and restores the ages of items and mobs on BDS", async () => {
  const {dir, pack} = runtimePack("entity-age-", observer);
  let bds: BedrockServer | undefined;
  try {
    const measure = async (server: BedrockServer, step: string) => {
      server.console(`scriptevent test:age ${step}`);
      await server.waitForLog(line => /AGE_TEST .*"kind":"(?:done|error)"/.test(line), 60_000, step);
      return Object.fromEntries(jsonLines<Record<string, any>>(server.log, "AGE_TEST").map(({kind, ...row}) => [kind, row]));
    };
    bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    const rows = await measure(bds, "first");
    expect(rows.error).toBeUndefined();
    expect(rows.count).toMatchObject({unknown: expect.stringContaining("dropped before the runtime could count"), ended: 5990});
    // Bedrock's clock is unknown, so the item is spawned again as soon as an age is written.
    expect(rows.extended).toEqual({count: 1, moved: true, age: 102});
    expect(rows.kept).toEqual({count: 1, moved: true, amount: 3, name: "kept", delay: 32767, age: -32768, score: 7, native: 7, old: null});
    expect(rows.ended.count).toBe(0);
    // Childhood that Bedrock ends by its own clock goes on; one that ends early was fed.
    expect(rows.mobs).toMatchObject({baby: [true], fed: [false], grown: [true], fedAge: 0});
    expect(rows.grown).toEqual({baby: [false], age: 0});
    bds = await bds.restart();
    const after = await measure(bds, "second");
    expect(after.error).toBeUndefined();
    expect(after.restarted.kept).toBe(-32768);
    expect(after.restarted.isBaby).toEqual([true]);
    // Both go on counting from where they stopped.
    for (const key of ["counted", "baby"]) {
      expect(after.restarted[key] - rows["before stop"]![key], key).toBeGreaterThanOrEqual(0);
      expect(after.restarted[key] - rows["before stop"]![key], key).toBeLessThan(200);
    }
    const {summoned} = after;
    for (const [name, row] of Object.entries<any>(summoned)) expect(row, name).toMatchObject({errors: [], count: 150});
    expect(summoned["summon cow"]).toMatchObject({babies: 0, riders: 0});
    expect(summoned["summon nbt"]).toMatchObject({babies: 0, riders: 0});
    // Only its rider is a baby.
    expect(summoned["summon strider"].babies).toBe(0);
    // 20% of 150 is 30; the bounds are about five standard deviations away.
    for (const type of ["hoglin", "piglin"]) {
      expect(summoned[`summon ${type}`].babies, type).toBeGreaterThan(5);
      expect(summoned[`summon ${type}`].babies, type).toBeLessThan(56);
    }
  } finally {
    await bds?.stop();
    rmSync(dir, {recursive: true, force: true});
  }
});

// #1267: what beforeEvents.entityRemove writes to an entity is sometimes lost, which leaves the value written before
// (poc/entity-age). That is too rare to wait for, so the observer puts an older value back into every second entity.
// Entities that really lost the write are counted by `test:left` and printed.
const awayObserver = `
import {ItemStack, system, world} from "@minecraft/server";
import {session} from "./main.js";
${layFloorSource}
const writes = JSON.parse(${JSON.stringify(JSON.stringify(Array.from({length: 10}, (_, i) => [`cow${i}] run data modify entity @s Age set value -5000`, `drop${i}] run data modify entity @s PickupDelay set value 10000s`]).flat().map(line => ir(`execute as @e[tag=${line}`)), (_, value) => value instanceof Map ? {map: [...value]} : value))}, (_, value) => Array.isArray(value?.map) ? new Map(value.map) : value);
const wait = ticks => new Promise(resolve => system.runTimeout(resolve, ticks));
const out = (kind, row) => console.warn("AWAY_TEST " + JSON.stringify({kind, ...row}));
const dim = () => world.getDimension("overworld");
// Each counter with an older value of it.
const counters = {"minecraft:item": {"je2be:item_age": "[0,0,false]", "je2be:pickup_delay": 10000}, "minecraft:cow": {"je2be:mob_age": "[-5000,null]"}};
const values = entity => JSON.stringify(Object.keys(counters[entity.typeId]).map(id => entity.getDynamicProperty(id) ?? null));
let phase = "", reverted = 0, loads, strays;
// The last known pickup delays and their ticks. What the runtime saves is compared with the ticks that passed (#1372).
const delays = new Map();
// Subscribed after the runtime, so both see what it wrote.
world.beforeEvents.entityRemove.subscribe(({removedEntity: entity}) => {
  if (!phase || !counters[entity.typeId]) return;
  entity.setDynamicProperty("test:left", phase);
  world.setDynamicProperty("test:expected:" + entity.id, values(entity));
  const known = delays.get(entity.id);
  if (known) {
    const stray = entity.getDynamicProperty("je2be:pickup_delay") - (known.value - (system.currentTick - known.tick));
    strays[stray] = (strays[stray] ?? 0) + 1;
  }
  if (reverted++ % 2) for (const [id, old] of Object.entries(counters[entity.typeId])) entity.setDynamicProperty(id, old);
});
world.afterEvents.entityLoad.subscribe(({entity}) => {
  if (!loads || !entity.isValid || !counters[entity.typeId]) return;
  const expected = world.getDynamicProperty("test:expected:" + entity.id), actual = values(entity);
  if (expected === undefined) return;
  world.setDynamicProperty("test:expected:" + entity.id, undefined);
  loads[entity.typeId]++;
  if (entity.getDynamicProperty("test:left") !== loads.phase) loads.lost++;
  if (actual !== expected) loads.wrong.push([entity.typeId, expected, actual]);
  if (entity.typeId === "minecraft:item") delays.set(entity.id, {value: entity.getDynamicProperty("je2be:pickup_delay"), tick: system.currentTick});
});
const areas = Array.from({length: 3}, (_, site) => ({from: 1008 + site * 320, name: "away" + site}));
const add = () => { for (const {from, name} of areas) dim().runCommand("tickingarea add " + from + " 0 1008 " + (from + 144) + " 0 1152 " + name); };
const ids = prefix => world.getDynamicPropertyIds().filter(id => id.startsWith(prefix)).length;
const spots = areas.flatMap(({from}, site) => Array.from({length: 100}, (_, i) => ({site, x: from + i % 10 * 16 + 0.5, y: -59.5, z: 1008.5 + Math.floor(i / 10) * 16})));
async function leave(name) {
  phase = name;
  strays = {};
  for (const area of areas) dim().runCommand("tickingarea remove " + area.name);
  for (let i = 0; i < 200 && spots.some(at => dim().isChunkLoaded(at)); i++) await wait(1);
  await wait(5);
  phase = "";
  out("left " + name, {copies: ids("je2be:left:"), strays});
}
async function back(name) {
  loads = {phase: name, "minecraft:item": 0, "minecraft:cow": 0, lost: 0, wrong: []};
  add();
  for (let i = 0; i < 400 && loads["minecraft:item"] + loads["minecraft:cow"] < 400; i++) await wait(1);
  await wait(5);
  out("back " + name, {...loads, copies: ids("je2be:left:")});
  loads = undefined;
}
const steps = {
  async first() {
    add();
    for (let i = 0; i < 400 && !spots.every(at => dim().isChunkLoaded(at)); i++) await wait(1);
    for (const [i, at] of spots.entries()) {
      const item = dim().spawnItem(new ItemStack("minecraft:apple"), at);
      item.clearVelocity();
      item.addTag("drop" + i % 10);
      if (at.site > 0) continue;
      const cow = dim().spawnEntity("minecraft:cow", {...at, x: at.x + 4}, {initialPersistence: true});
      cow.addTag("cow" + i % 10);
      cow.addEffect("slowness", 20000000, {amplifier: 255, showParticles: false}); // One that walks out of the area does not return with it.
    }
    await wait(2);
    out("writes", {results: writes.map(write => { const {core} = session.execute(write); return core?.success ? core.result : core?.error ?? "not executed"; })});
    for (const {id} of dim().getEntities({type: "minecraft:item"})) delays.set(id, {value: 10000, tick: system.currentTick});
    await wait(97); // Between two periodic saves.
    await leave("first");
    await wait(100);
    await back("first");
    await wait(50);
    await leave("second");
    await wait(100);
  },
  async second() {
    await back("second");
    // Entities that end leave no copy.
    for (const entity of dim().getEntities({type: "minecraft:item"})) entity.remove();
    for (const entity of dim().getEntities({type: "minecraft:cow"})) entity.remove();
    await wait(5);
    out("ended", {copies: ids("je2be:left:")});
  },
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "test:away") return;
  (async () => { while (!session) await wait(1); await steps[message](); out("done", {}); })().catch(error => out("error", {error: String(error) + error.stack}));
});`;

it("keeps the ages and pickup delays of entities whose chunk unloads, also over a restart", async () => {
  const {dir, pack} = runtimePack("entity-away-", awayObserver);
  let bds: BedrockServer | undefined;
  try {
    const measure = async (server: BedrockServer, step: string) => {
      server.console(`scriptevent test:away ${step}`);
      await server.waitForLog(line => /AWAY_TEST .*"kind":"(?:done|error)"/.test(line), 120_000, step);
      return jsonLines<Record<string, any>>(server.log, "AWAY_TEST");
    };
    bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    const rows = await measure(bds, "first");
    bds = await bds.restart();
    rows.push(...await measure(bds, "second"));
    console.log(`entity-age away: ${JSON.stringify(rows)}`);
    const row = (kind: string) => rows.find(row => row.kind === kind);
    expect(row("error")).toBeUndefined();
    for (const name of ["first", "second"]) {
      expect(row(`left ${name}`)).toMatchObject({copies: 700});
      // The runtime may have counted the current tick or not.
      const {strays} = row(`left ${name}`)!;
      expect(Object.values<number>(strays).reduce((sum, count) => sum + count, 0)).toBe(300);
      for (const stray of Object.keys(strays)) expect(Math.abs(Number(stray)), stray).toBeLessThanOrEqual(1);
      expect(row(`back ${name}`)).toMatchObject({"minecraft:item": 300, "minecraft:cow": 100, wrong: [], copies: 0});
    }
    expect(row("writes")!.results).toEqual(Array(10).fill([10, 30]).flat());
    expect(row("ended")).toMatchObject({copies: 0});
  } finally {
    await bds?.stop();
    rmSync(dir, {recursive: true, force: true});
  }
});
