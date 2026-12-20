// #1180: 銅ゴーレムの装備のスロットを、ランタイムが防具立てなど（commandEquipment）と同じ hasitem と replaceitem で読み書きできるか。
// JE2BE_GOLEM_RESULTS=1 を付けると results.equipment.json を書き直す。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BedrockServer, createDataPack } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { expect, it } from "vitest";

const resultsFile = new URL("./results.equipment.json", import.meta.url);
const script = `
import { system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const run = (c, on) => { try { return on.runCommand(c).successCount; } catch (e) { return "error: " + String(e).split("\\n")[0]; } };
const has = (g, item, slot = "slot.weapon.mainhand", quantity = "1..") => run("testfor @s[hasitem={item=" + item + ",location=" + slot + ",quantity=" + quantity + "}]", g);
async function probe() {
 run("gamerule domobspawning false", dim());
 for (const e of dim().getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
 // No chest nearby, so the golem has nowhere to take or put items.
 const g = dim().spawnEntity("minecraft:copper_golem", {x: 8.5, y: -60, z: 8.5});
 g.getComponent("minecraft:movement").setCurrentValue(0);
 await system.waitTicks(5);
 const r = {equippable: g.getComponent("minecraft:equippable") !== undefined};
 r.empty = {keepAir: run("replaceitem entity @s slot.weapon.mainhand 0 keep air", g), anyPaper: has(g, "paper")};
 r.set = {replace: run("replaceitem entity @s slot.weapon.mainhand 0 paper 3", g)};
 await system.waitTicks(2);
 Object.assign(r.set, {paper: has(g, "paper"), stick: has(g, "stick"), exact3: has(g, "paper", undefined, "3"), atLeast4: has(g, "paper", undefined, "4..")});
 r.filled = {keepAir: run("replaceitem entity @s slot.weapon.mainhand 0 keep air", g), keepStick: run("replaceitem entity @s slot.weapon.mainhand 0 keep stick 1", g)};
 r.filled.stillPaper3 = has(g, "paper", undefined, "3");
 r.offhand = {replace: run("replaceitem entity @s slot.weapon.offhand 0 paper 1", g), paper: has(g, "paper", "slot.weapon.offhand")};
 r.head = {replace: run("replaceitem entity @s slot.armor.head 0 carved_pumpkin 1", g), pumpkin: has(g, "carved_pumpkin", "slot.armor.head")};
 r.clear = {replace: run("replaceitem entity @s slot.weapon.mainhand 0 air", g)};
 await system.waitTicks(2);
 Object.assign(r.clear, {paper: has(g, "paper"), keepAir: run("replaceitem entity @s slot.weapon.mainhand 0 keep air", g)});
 // Twenty ticks later the slot still holds what was set, so the golem does not drop or use it on its own.
 run("replaceitem entity @s slot.weapon.mainhand 0 paper 1", g);
 await system.waitTicks(20);
 r.after20Ticks = {paper: has(g, "paper")};
 g.remove();
 return r;
}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:equipment") return;
 try { console.warn("GOLEM_RESULT " + JSON.stringify(await probe())); } catch (e) { console.warn("GOLEM_ERROR " + e + e.stack); }
});
`;

it("records whether hasitem and replaceitem read and write a copper golem's slots", async () => {
  const pack = createDataPack();
  const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"));
  writeFileSync(join(pack, "scripts/main.js"), script);
  let result: unknown;
  try {
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 15, 15]});
    try {
      const from = bds.log.length;
      bds.console("scriptevent probe:equipment run");
      const done = (l: string, i: number) => i >= from && /GOLEM_(RESULT|ERROR)/.test(l);
      await expect.poll(() => bds.log.some(done), {timeout: 60_000, interval: 50}).toBe(true);
      const line = bds.log.find(done)!;
      expect(line).not.toContain("GOLEM_ERROR");
      result = JSON.parse(line.split("GOLEM_RESULT ")[1]!);
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
  if (process.env.JE2BE_GOLEM_RESULTS) writeFileSync(resultsFile, JSON.stringify(result, null, 1) + "\n");
  expect(result).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
}, 180_000);
