// #1136: 銅ゴーレムの手持ち・停止・受け渡し・酸化を、BDS の安定版 Script API とコマンドでどこまで読み書きできるか。
// クリックだけは GameTest の試験用プレイヤー（別パック、ベータ）で行う。
// JE2BE_GOLEM_RESULTS=1 を付けると results.bedrock.json を書き直す。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BedrockServer, createDataPack } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { expect, it } from "vitest";
import { createSimulatedPlayerPack, simulatedInput } from "../../packages/bridge/src/simulated-player.ts";

const resultsFile = new URL("./results.bedrock.json", import.meta.url);
const script = `
import { ItemStack, system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const run = (c, on = dim()) => { try { return on.runCommand(c).successCount; } catch (e) { return "error: " + String(e).split("\\n")[0]; } };
const attempt = f => { try { return f() ?? null; } catch (e) { return "error: " + String(e).split("\\n")[0]; } };
const wait = n => system.waitTicks(n);
async function until(what, test, limit = 1200, state) { for (let i = 0; i < limit; i++) { if (test()) return; await wait(1); } throw Error("timeout: " + what + (state ? " " + JSON.stringify(state()) : "")); }
const source = {x: 3, y: -60, z: 28}, target = {x: 20, y: -60, z: 28};
const items = at => { const c = dim().getBlock(at)?.getComponent("minecraft:inventory")?.container; const out = []; for (let i = 0; c && i < c.size; i++) { const s = c.getItem(i); if (s) out.push(stack(s)); } return out; };
const stack = s => ({id: s.typeId, count: s.amount, lore: s.getRawLore()});
const drops = () => dim().getEntities({type: "minecraft:item"}).map(e => stack(e.getComponent("minecraft:item").itemStack));
const holds = (g, item = "paper") => g.isValid && run("testfor @s[hasitem={item=" + item + ",location=slot.weapon.mainhand}]", g) === 1;
const paper = () => { const s = new ItemStack("minecraft:paper", 1); s.setLore([{rawtext: [{text: "hint"}, {translate: "§r", with: ['{"id":"note"}']}]}]); return s; };
const distance = (a, b) => Math.hypot(a.x - b.x - 0.5, a.z - b.z - 0.5);
async function reset(item = true, at = {x: 5.5, y: -60, z: 28.5}) {
 for (const g of dim().getEntities({type: "minecraft:copper_golem"})) g.remove();
 for (const g of dim().getEntities({type: "minecraft:item"})) g.remove();
 run("fill 2 -60 26 22 -57 30 barrier"); run("fill 3 -60 27 21 -58 29 air");
 run('setblock 3 -60 28 waxed_copper_chest ["minecraft:cardinal_direction"="east"]'); run('setblock 20 -60 28 chest ["minecraft:cardinal_direction"="west"]');
 await wait(2);
 if (item) dim().getBlock(source).getComponent("minecraft:inventory").container.setItem(0, paper());
 const g = dim().spawnEntity("minecraft:copper_golem", at); g.addTag("golem"); return g;
}
// A golem sometimes climbs onto the edge of the source chest after the pickup and stays there for more than 1,200 ticks (#1189), so a stuck one is replaced.
async function fresh(body) {
 for (let tries = 1; ; tries++) {
  const g = await reset();
  try { return await body(g); } catch (e) { if (tries === 3 || !String(e).startsWith("Error: timeout")) throw e; console.warn("GOLEM_RETRY " + e); }
 }
}
const state = g => () => ({valid: g.isValid, held: holds(g), interaction: interaction(g), at: g.location, source: items(source).length, target: items(target).length});
// The golem stands within reach of the chest when chest_interaction says what it does there.
const interaction = g => g.getProperty("minecraft:chest_interaction");
const stops = {
 movement: g => { g.getComponent("minecraft:movement").setCurrentValue(0); },
 slowness: g => { g.addEffect("minecraft:slowness", 20000, {amplifier: 255, showParticles: false}); },
 teleport: g => { const at = g.location, rotation = g.getRotation(); const id = system.runInterval(() => g.isValid ? g.teleport(at, {rotation}) : system.clearRun(id), 1); return () => system.clearRun(id); },
};
async function stopped(g, n) {
 const from = g.location; let most = 0;
 for (let i = 0; i < n; i++) { await wait(1); most = Math.max(most, Math.hypot(g.location.x - from.x, g.location.z - from.z)); }
 return {movedUnder: [0.01, 0.5, 2].find(l => most < l) ?? "more", held: holds(g), target: items(target)};
}
let clicked;
async function probe() {
 const r = {};
 // Slimes of the flat world push golems and attack the player.
 run("gamerule domobspawning false");
 for (const e of dim().getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
 let g = await reset(false);
 await wait(5);
 r.components = g.getComponents().map(c => c.typeId).sort();
 r.missing = Object.fromEntries(["minecraft:equippable", "minecraft:inventory", "minecraft:item"].map(id => [id, g.getComponent(id) === undefined]));
 const level = () => g.getProperty("minecraft:oxidation_level");
 r.weather = {initial: level()};
 for (const value of ["exposed", "weathered", "oxidized", "rusty"]) r.weather[value] = {set: attempt(() => g.setProperty("minecraft:oxidation_level", value)), read: null};
 for (const value of ["exposed", "weathered", "oxidized"]) { g.setProperty("minecraft:oxidation_level", value); r.weather[value].sameTick = level(); await wait(2); r.weather[value].read = level(); }

 g = await fresh(async g => {
 // Which tick first shows each sign of the pickup, counted from the first one.
 const signs = {property: () => interaction(g) === "take", held: () => holds(g), source: () => items(source).length === 0, idle: () => holds(g) && interaction(g) === "none"}, seen = {};
 await until("pickup signs", () => { for (const [name, test] of Object.entries(signs)) if (seen[name] === undefined && test()) seen[name] = system.currentTick; return Object.keys(seen).length === 4; }, 1200, state(g));
 const first = Math.min(...Object.values(seen));
 r.pickup = Object.fromEntries(Object.entries(seen).map(([name, tick]) => [name, tick - first]));
 r.held = {source: items(source), hasitem: holds(g), wrong: holds(g, "stick"), loot: run("loot spawn 5 -59 33 kill @e[type=copper_golem]")};
 await wait(2); r.held.lootDrops = [...new Set(drops().map(d => d.id))];
 for (const e of dim().getEntities({type: "minecraft:item"})) e.remove();
 await until("delivery", () => items(target).length > 0, 1200, state(g));
 r.delivered = {held: holds(g), target: items(target)};
 return g;
 });

 r.stopFar = {}; r.stopNextToTarget = {};
 for (const [name, stop] of Object.entries(stops)) {
  for (const near of [false, true]) {
   g = await fresh(async g => { await until(name + " position", () => holds(g) && (near ? interaction(g) === "put" : distance(g.location, source) >= 5), 1200, state(g)); return g; });
   const undo = stop(g); await wait(10);
   const result = r[near ? "stopNextToTarget" : "stopFar"][name] = await stopped(g, 120);
   if (near) result.distanceUnder2 = distance(g.location, target) < 2;
   else {
    const player = world.getAllPlayers()[0];
    player.teleport({x: g.location.x - 1.5, y: -60, z: g.location.z}, {facingLocation: g.location});
    await wait(5); clicked = undefined;
    console.warn("GOLEM_CLICK");
    await until("click", () => clicked); await wait(3);
    if (holds(g)) throw Error("missed click: " + JSON.stringify({name, golem: g.location, player: player.location, health: player.getComponent("minecraft:health").currentValue, others: dim().getEntities().map(e => e.typeId)}));
    const inventory = player.getComponent("minecraft:inventory").container;
    const got = []; for (let i = 0; i < inventory.size; i++) { const s = inventory.getItem(i); if (s) got.push(stack(s)); }
    result.click = {held: holds(g), item: [...drops(), ...got]};
    inventory.clearAll(); player.teleport({x: 8.5, y: -59, z: 8.5});
   }
   undo?.();
  }
 }

 r.statue = await statues();
 return r;
}
// Each tick has a small chance, so eight golems of each kind are compared instead of one.
async function statues() {
 for (const e of dim().getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
 run("fill 2 -60 26 22 -57 30 air");
 const all = [];
 for (let i = 0; i < 16; i++) {
  const x = 5 + (i % 4) * 10, z = 18 + Math.floor(i / 4) * 7;
  run("fill " + (x - 2) + " -60 " + (z - 2) + " " + (x + 2) + " -58 " + (z + 2) + " barrier"); run("fill " + (x - 1) + " -60 " + (z - 1) + " " + (x + 1) + " -59 " + (z + 1) + " air");
  const g = dim().spawnEntity("minecraft:copper_golem", {x: x + 0.5, y: -60, z: z + 0.5});
  run("replaceitem entity @s slot.weapon.mainhand 0 paper", g);
  all.push({g, x, z, event: i % 2 === 0});
 }
 await wait(20);
 for (const {g, event} of all) { stops.movement(g); g.setProperty("minecraft:oxidation_level", "oxidized"); if (event) g.triggerEvent("minecraft:maximum_oxidation"); }
 for (let i = 0; i < 1600 && all.some(a => a.event && a.g.isValid); i++) await wait(1);
 await wait(5);
 const result = {};
 for (const event of [false, true]) {
  const group = all.filter(a => a.event === event), gone = group.filter(a => !a.g.isValid);
  const statue = ({x, z}) => run("fill " + (x - 1) + " -60 " + (z - 1) + " " + (x + 1) + " -59 " + (z + 1) + " air replace oxidized_copper_golem_statue") === 1;
  const dropped = ({x, z}) => dim().getEntities({type: "minecraft:item", location: {x: x + 0.5, y: -60, z: z + 0.5}, maxDistance: 3}).some(e => e.getComponent("minecraft:item").itemStack.typeId === "minecraft:paper");
  result[event ? "withEvent" : "propertyOnly"] = {none: gone.length === 0, most: gone.length > 4, goneLeaveStatueAndPaper: gone.every(a => dropped(a) && statue(a))};
 }
 for (const {x, z} of all) run("fill " + (x - 2) + " -60 " + (z - 2) + " " + (x + 2) + " -58 " + (z + 2) + " air");
 for (const e of dim().getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
 return result;
}
// Golems without a chest, which stroll if they can. They are read again after a restart.
const penned = ["movement", "slowness", "free"];
async function pens() {
 for (const g of dim().getEntities({type: "minecraft:copper_golem"})) g.remove();
 run("fill 2 -60 26 22 -57 30 air");
 for (const [i, name] of penned.entries()) {
  // One pen each, so that the walking golem cannot push the stopped ones.
  const x = 8 + i * 10; run("fill " + (x - 3) + " -60 25 " + (x + 3) + " -57 31 barrier"); run("fill " + (x - 2) + " -60 26 " + (x + 2) + " -58 30 air");
  const g = dim().spawnEntity("minecraft:copper_golem", {x: 8.5 + i * 10, y: -60, z: 28.5});
  g.addTag(name); g.setProperty("minecraft:oxidation_level", "weathered"); run("replaceitem entity @s slot.weapon.mainhand 0 paper", g); stops[name]?.(g);
 }
 await wait(20);
 return await strolls();
}
async function strolls() {
 const all = penned.map(name => dim().getEntities({tags: [name]})[0]), from = all.map(g => g.location), most = all.map(() => 0);
 // A free golem sometimes stands still for more than 400 ticks (#1189), so the watch goes on until it walks.
 const free = penned.indexOf("free");
 for (let i = 0; i < 400 || (most[free] <= 0.01 && i < 2400); i++) { await wait(1); all.forEach((g, n) => { most[n] = Math.max(most[n], Math.hypot(g.location.x - from[n].x, g.location.z - from[n].z)); }); }
 if (most[free] <= 0.01) console.warn("GOLEM_STILL " + JSON.stringify(state(all[free])()));
 return Object.fromEntries(all.map((g, n) => [penned[n], {moved: most[n] > 0.01, held: holds(g), oxidation: g.getProperty("minecraft:oxidation_level")}]));
}
const ops = {run: probe, pens, strolls: async () => { await until("golems", () => penned.every(name => dim().getEntities({tags: [name]}).length === 1)); return strolls(); }};
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id === "probe:clicked") clicked = true;
 const op = ops[id.slice(6)];
 if (!id.startsWith("probe:") || !op) return;
 try { console.warn("GOLEM_RESULT " + JSON.stringify(await op())); } catch (e) { console.warn("GOLEM_ERROR " + e + e.stack); }
});
`;

it("records what stable scripts and commands can do with a copper golem", async () => {
  const pack = createDataPack(), players = createSimulatedPlayerPack(["GolemBot"], true);
  const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"));
  writeFileSync(join(pack, "scripts/main.js"), script);
  let result: unknown;
  const call = async (bds: BedrockServer, op: string) => {
    let from = bds.log.length;
    bds.console(`scriptevent probe:${op} run`);
    for (;;) {
      const pending = (l: string, i: number) => i >= from && /GOLEM_(RESULT|ERROR|CLICK)/.test(l);
      await expect.poll(() => bds.log.some(pending), {timeout: 400_000, interval: 50}).toBe(true);
      const at = bds.log.findIndex(pending), line = bds.log[at]!;
      from = at + 1;
      if (!line.includes("GOLEM_CLICK")) {
        expect(line).not.toContain("GOLEM_ERROR");
        return JSON.parse(line.split("GOLEM_RESULT ")[1]!) as Record<string, unknown>;
      }
      await simulatedInput(bds, {op: "interact", name: "GolemBot", tag: "golem"});
      bds.console("scriptevent probe:clicked run");
    }
  };
  try {
    let bds = await BedrockServer.start({behaviorPacks: [pack, players], tickingArea: [0, 0, 47, 47]});
    try {
      await bds.waitForLog(l => l.includes("JE2BE_SIMULATED_PLAYER_READY"), 60_000, "player");
      const probed = await call(bds, "run"), before = await call(bds, "pens");
      bds = await bds.restart();
      result = {...probed, restart: {before, after: await call(bds, "strolls")}};
    } finally { await bds.stop(); }
  } finally { for (const dir of [pack, players]) rmSync(dir, {recursive: true, force: true}); }
  if (process.env.JE2BE_GOLEM_RESULTS) writeFileSync(resultsFile, JSON.stringify(result, null, 1) + "\n");
  expect(result).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
}, 900_000);
