// #1179: what the scenario datapack/copper-golem-state cannot show: a restart, a golem saved in the Java world, and the
// change into a statue, whose time differs for each golem.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, jsonLines, paths } from "@je2be/bridge";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { buildConvertedWorld } from "../../bridge/src/scenario/run.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const ir = (line: string) => { const parsed = parser.parse(line); if (!parsed.ok) throw Error(parsed.error.message); return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(line, parsed.nodes)}); };
const read = (tag: string) => [`data modify storage t:golem ${tag}.ai set from entity @e[tag=${tag},limit=1] NoAI`, `data modify storage t:golem ${tag}.weather set from entity @e[tag=${tag},limit=1] weather_state`];
const lines = {
  stop: ["data merge entity @e[tag=live,limit=1] {NoAI:1b,weather_state:\"weathered\"}"],
  read: ["data remove storage t:golem {}", ...["saved", "live", "free"].flatMap(read)],
  release: ["data remove entity @e[tag=saved,limit=1] NoAI", "data modify entity @e[tag=live,limit=1] NoAI set value 0b"],
  rust: ["execute as @e[tag=statue] run data modify entity @s weather_state set value \"oxidized\""],
  // One of them is changed back in the same tick, the others after a second.
  flip: ["execute as @e[tag=flipped] run data modify entity @s weather_state set value \"oxidized\"", "execute as @e[tag=flipped] run data modify entity @s weather_state set value \"exposed\""],
  back: ["execute as @e[tag=kept] run data modify entity @s weather_state set value \"weathered\""],
};

const observer = `
import {system, world} from "@minecraft/server";
import {session, deserializeCommandIR} from "./main.js";
const lines = ${JSON.stringify(Object.fromEntries(Object.entries(lines).map(([name, list]) => [name, list.map(ir)])))};
const dim = () => world.getDimension("overworld");
const out = (kind, row) => console.warn("GOLEM_TEST " + JSON.stringify({kind, ...row}));
const run = name => lines[name].map(line => { const {core} = session.execute(deserializeCommandIR(line).document.ir); return core?.success ? core.result : core?.error ?? "not executed"; });
const one = tag => dim().getEntities({tags: [tag]})[0];
const movement = tag => one(tag).getComponent("minecraft:movement").currentValue;
// A golem that is not stopped sometimes stands still for more than 600 ticks (#1391), so the watch goes on until all the
// \`walkers\` have walked. The others are watched for the same time. \`walked\` is the tick of the first step.
async function strolls(walkers) {
  const tags = ["saved", "live", "free"], from = tags.map(tag => one(tag).location), walked = {};
  for (let i = 1; i <= 600 || (i <= 2400 && walkers.some(tag => !walked[tag])); i++) {
    await system.waitTicks(1);
    tags.forEach((tag, n) => { const at = one(tag).location; if (Math.hypot(at.x - from[n].x, at.z - from[n].z) > 0.05) walked[tag] ??= i; });
  }
  return {moved: Object.fromEntries(tags.map(tag => [tag, tag in walked])), walked, at: Object.fromEntries(tags.map(tag => [tag, one(tag).location]))};
}
const state = () => { const errors = run("read").filter(result => typeof result === "string"); return {errors, levels: Object.fromEntries(["saved", "live", "free"].map(tag => [tag, one(tag).getProperty("minecraft:oxidation_level")])), speeds: Object.fromEntries(["saved", "live", "free"].map(tag => [tag, Math.round(movement(tag) * 1000) / 1000]))}; };
const ops = {
  async first() {
    out("stopped", {result: run("stop")});
    await system.waitTicks(3);
    out("state", {...state(), ...await strolls(["free"])});
  },
  async second() {
    out("restarted", {...state(), ...await strolls(["free"])});
    out("released", {result: run("release"), ...state(), ...await strolls(["saved", "live", "free"])});
  },
  async statues() {
    const pens = [];
    for (let i = 0; i < 24; i++) {
      const x = 4 + (i % 8) * 4, z = 34 + Math.floor(i / 8) * 4;
      dim().runCommand("fill " + (x - 1) + " 88 " + (z - 1) + " " + (x + 1) + " 90 " + (z + 1) + " glass"); dim().runCommand("fill " + x + " 88 " + z + " " + x + " 89 " + z + " air");
      const golem = dim().spawnEntity("minecraft:copper_golem", {x: x + 0.5, y: 88, z: z + 0.5});
      for (const tag of i < 8 ? ["statue"] : i < 16 ? ["statue", "kept"] : ["flipped"]) golem.addTag(tag);
      pens.push({golem, group: i < 8 ? "statue" : i < 16 ? "kept" : "flipped"});
    }
    await system.waitTicks(5);
    const start = system.currentTick, gone = new Map();
    const look = () => { for (const pen of pens) if (!pen.golem.isValid && !gone.has(pen)) gone.set(pen, system.currentTick - start); };
    run("rust"); run("flip");
    await system.waitTicks(1);
    run("back");
    // A golem that can change does so within 793 ticks in 114 of 114 cases (#1136).
    for (let i = 0; i < 1600; i++) { await system.waitTicks(1); look(); }
    const lost = group => pens.filter(pen => pen.group === group && gone.has(pen)).map(pen => gone.get(pen));
    // A golem may begin the change in the one tick it is oxidized, before it is changed back: 1 of 363 did, at tick 2 (#1391).
    out("statues", {statue: lost("statue").length, kept: lost("kept").filter(tick => tick > 2), flipped: lost("flipped"), early: lost("kept").filter(tick => tick <= 2),
      levels: [...new Set(pens.filter(pen => pen.group !== "statue" && pen.golem.isValid).map(({golem}) => golem.getProperty("minecraft:oxidation_level")))].sort()});
  },
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
  if (id !== "test:golem") return;
  (async () => {
    while (!session || !["saved", "live", "free"].every(one)) await system.waitTicks(1);
    await ops[message]();
    out("done", {});
  })().catch(error => out("error", {error: String(error) + error.stack}));
});`;

it("keeps a copper golem stopped over a restart, gives its speed back, and takes a statue back", async () => {
  const pen = (x: number) => [`fill ${x - 3} 88 5 ${x + 3} 90 11 glass`, `fill ${x - 2} 88 6 ${x + 2} 89 10 air`];
  const {work, world, report} = await buildConvertedWorld({
    id: "copper-golem", description: "", setup: ["gamerule spawn_mobs false", "fill 0 87 0 45 87 45 stone", ...[6, 14, 22].flatMap(pen),
      ...([["saved", 6, "NoAI:1b,"], ["live", 14, ""], ["free", 22, ""]] as const).map(([tag, x, data]) => `summon copper_golem ${x}.5 88 8.5 {${data}Tags:["${tag}"]}`)],
    actions: [], observe: {},
  }, []);
  let bds: BedrockServer | undefined;
  try {
    expect(report.entities.fields.filter(({field}) => field === "NoAI")).toEqual([]);
    const pack = join(world, "behavior_packs/je2be_init"), file = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(join(pack, "scripts/observer.js"), observer);
    manifest.modules[0].entry = "scripts/observer.js";
    writeFileSync(file, JSON.stringify(manifest));
    bds = await BedrockServer.start({world, worldSettings: "preserve", tickingArea: [0, 0, 47, 47]});
    const measure = async (step: string) => {
      const from = bds!.log.length;
      bds!.console(`scriptevent test:golem ${step}`);
      await expect.poll(() => bds!.log.slice(from).some(line => /GOLEM_TEST .*"kind":"(?:done|error)"/.test(line)), {timeout: 300_000, interval: 100}).toBe(true);
      const rows = Object.fromEntries(jsonLines<Record<string, any>>(bds!.log.slice(from), "GOLEM_TEST").map(({kind, ...row}) => [kind, row]));
      expect(rows.error).toBeUndefined();
      return rows;
    };
    const absent = "no elements match the path";
    const held = {levels: {saved: "unoxidized", live: "weathered", free: "unoxidized"}, speeds: {saved: 0, live: 0, free: 0.2}, moved: {saved: false, live: false, free: true}};
    const first = await measure("first");
    expect(first.stopped).toEqual({result: [1]});
    expect(first.state, JSON.stringify(first.state)).toMatchObject(held);
    bds = await bds.restart();
    const second = await measure("second");
    expect(second.restarted, JSON.stringify(second.restarted)).toMatchObject(held);
    // Only the golem that never had the flag lacks it.
    for (const {errors} of [first.state, second.restarted]) expect(errors.filter((error: string) => error.includes(absent))).toHaveLength(1);
    expect(second.released, JSON.stringify(second.released)).toMatchObject({result: [1, 1], speeds: {saved: 0.2, live: 0.2, free: 0.2}, moved: {saved: true, live: true, free: true}});
    // `kept` and `flipped` are the ticks at which golems that were changed back were lost.
    const {statues} = await measure("statues");
    expect(statues, JSON.stringify(statues)).toMatchObject({statue: 8, kept: [], flipped: [], levels: ["exposed", "weathered"]});
  } finally {
    await bds?.stop();
    rmSync(work, {recursive: true, force: true});
  }
}, 900_000);
