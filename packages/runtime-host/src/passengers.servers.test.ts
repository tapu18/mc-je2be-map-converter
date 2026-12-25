// #1426: every type of `passengerTypes` rides a display on BDS: summoned with it, moved with it in the same tick for the
// runtime, and seated after a few ticks and after a restart. The scenario datapack/display-passenger compares with Java.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines, paths, waitForLog } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { CommandParser, passengerTypes, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const ir = (line: string) => { const parsed = parser.parse(line); if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`); return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(line, parsed.nodes)}); };
const types = [...passengerTypes].map(id => id.slice("minecraft:".length));
const at = (n: number) => [2.5 + (n % 12) * 4, 91, 2.5 + Math.floor(n / 12) * 4];
/** Bedrock has no NoAI for most of them, and some fight. Each pair is alone in its glass cell. */
const lines = {
  summon: types.map((type, n) => `summon text_display ${at(n).join(" ")} {Tags:["d${n}"],Passengers:[{id:"minecraft:${type}",Tags:["r${n}"],PersistenceRequired:1b}]}`),
  same: types.map((_, n) => `execute at @e[tag=d${n}] if entity @e[tag=r${n},distance=..0.51]`),
  on: types.map((_, n) => `execute as @e[tag=d${n}] on passengers if entity @s[tag=r${n}]`),
  has: types.map((_, n) => `execute if data entity @e[tag=d${n},limit=1] Passengers[0]`),
};
const observer = `
import {system, world} from "@minecraft/server";
import {RuntimeSession, deserializeCommandIR} from "./runtime.js";
const lines = ${JSON.stringify(Object.fromEntries(Object.entries(lines).map(([name, list]) => [name, list.map(ir)])))};
const types = ${JSON.stringify(types)}, session = new RuntimeSession();
const fails = name => types.flatMap((type, n) => { const core = session.execute(deserializeCommandIR(lines[name][n]).document.ir).core; return core?.success ? [] : [type + ": " + (core?.error ?? "not executed")]; });
/** Where Bedrock seats each rider, against where the runtime says it is. */
const seats = () => types.flatMap((type, n) => {
  const d = world.getDimension("overworld"), v = d.getEntities({tags: ["d" + n]})[0], r = d.getEntities({tags: ["r" + n]})[0];
  if (!v || !r) return [type + ": gone"];
  const [x, y, z] = session.state.host.entityById(r.id).position, p = r.location;
  return Math.hypot(x - p.x, y - p.y, z - p.z) < 0.01 ? [] : [type + ": " + [p.x - x, p.y - y, p.z - z]];
});
/** The converted line runs tp as a native command. */
const move = () => types.forEach((_, n) => world.getDimension("overworld").runCommand("execute as @e[tag=d" + n + "] at @s run tp @s ~ ~2 ~"));
const steps = {
  async first() {
    const summon = fails("summon");
    await system.waitTicks(2);
    move();
    const same = fails("same");
    await system.waitTicks(5);
    return {summon, same, on: fails("on"), has: fails("has"), seats: seats()};
  },
  async second() { return {on: fails("on"), has: fails("has"), seats: seats()}; },
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id === "test:ride") steps[message]().then(result => console.warn("RIDE " + JSON.stringify(result)), error => console.warn("RIDE " + JSON.stringify({error: String(error)})));
});`;

it("seats each passenger type on a display and keeps it there over a restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "je2be-passengers-"));
  let bds: BedrockServer | undefined;
  try {
    writeInitPack(root);
    const pack = join(root, "behavior_packs/je2be_init");
    writeFileSync(join(pack, "scripts/runtime.js"), readFileSync(join(pack, "scripts/main.js")));
    writeFileSync(join(pack, "scripts/main.js"), observer);
    bds = await BedrockServer.start({behaviorPacks: [pack]});
    await bds.exec("tickingarea add 0 89 0 50 100 47 ride");
    await bds.exec("gamerule doMobSpawning false");
    await bds.exec("gamerule mobGriefing false");
    await bds.exec("time set midnight");
    await bds.exec("fill 0 89 0 49 96 31 glass");
    for (const [n] of types.entries()) {
      const [x, , z] = at(n).map(Math.floor) as [number, number, number];
      await bds.exec(`fill ${x - 1} 90 ${z - 1} ${x + 1} 95 ${z + 1} air`);
    }
    const measure = async (step: string) => {
      const from = bds!.log.length;
      bds!.console(`scriptevent test:ride ${step}`);
      await waitForLog(bds!.log, line => line.includes("RIDE "), 60_000, from);
      return jsonLines(bds!.log, "RIDE", from)[0];
    };
    expect(await measure("first")).toEqual({summon: [], same: [], on: [], has: [], seats: []});
    bds = await bds.restart();
    await bds.exec("tickingarea list");
    await expect.poll(async () => await measure("second"), {timeout: 30_000, interval: 1000}).toEqual({on: [], has: [], seats: []});
  } finally {
    await bds?.stop();
    rmSync(root, {recursive: true, force: true});
  }
}, 240_000);
