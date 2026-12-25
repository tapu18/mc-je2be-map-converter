// #1200: a painting whose variant changes keeps its scores, and comes back when Bedrock drops the new variant.
import {cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {expect, it} from "vitest";
import {CommandParser, paintingStructures, toCommandIR, type CommandTreeNode} from "@je2be/core";
import {BedrockServer, jsonLines, paths} from "@je2be/bridge";
import {layFloorSource} from "../../bridge/src/poc-kit.ts";
import {SCRIPT_API_VERSION} from "@je2be/converter";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const ir = (line: string) => { const parsed = parser.parse(line); if (!parsed.ok) throw Error(parsed.error.message); return toCommandIR(line, parsed.nodes); };
/** Paintings on the wall z=0, all kebab at first. `pool` also needs the block to the east, and `graham` the one above. */
const cases: Record<string, {to: string; before?: string; then?: string[]}> = {
  fits: {to: "graham"},
  wall: {to: "pool", before: "setblock 12 -58 0 air", then: ["tag @e[tag=wall] add late", "scoreboard players set @e[tag=wall] s 9"]},
  block: {to: "pool", before: "setblock 20 -58 1 stone"},
  other: {to: "pool"},
  twice: {to: "graham", before: "setblock 36 -58 0 air", then: ['data modify entity @e[tag=twice,limit=1] variant set value "minecraft:pool"']},
  killed: {to: "graham", then: ["kill @e[tag=killed]"]},
  bare: {to: "graham", before: "setblock 51 -58 0 air"},
  // The pack of this test has no structure for this one, so Bedrock refuses to place it.
  missing: {to: "bomb"},
};
const x = (name: string) => 3 + Object.keys(cases).indexOf(name) * 8;
const summon = (name: string, at: number) => `summon painting ${at} -58 1 {variant:"minecraft:kebab",facing:0b,Tags:["${name}"]}`;
const names = Object.keys(cases);
const setup = ["scoreboard objectives add s dummy", ...names.flatMap(name => [summon(name, x(name)), `scoreboard players set @e[tag=${name}] s 7`]), summon("second", x("other") + 1)];
const change = (name: string) => [`data modify entity @e[tag=${name},limit=1] variant set value "minecraft:${cases[name]!.to}"`, ...cases[name]!.then ?? []];
const read = (name: string) => ({variant: `data get entity @e[tag=${name},limit=1] variant`, score: `scoreboard players get @e[tag=${name},limit=1] s`,
  selected: `execute if entity @e[type=painting,tag=${name},scores={s=1..}]`});
const lines = Object.fromEntries([...setup, ...names.flatMap(name => [...change(name), ...Object.values(read(name))])].map(line => [line, ir(line)]));

const observer = `
import {ItemStack, system, world} from "@minecraft/server";
import {session} from "./main.js";
${layFloorSource}
const lines = JSON.parse(${JSON.stringify(JSON.stringify(lines, (_, value) => value instanceof Map ? {map: [...value]} : value))}, (_, value) => Array.isArray(value?.map) ? new Map(value.map) : value);
const cases = ${JSON.stringify(Object.fromEntries(names.map(name => [name, {x: x(name), before: cases[name]!.before, change: change(name), read: read(name)}])))};
const out = (kind, row) => console.warn("PAINTING_TEST " + JSON.stringify({kind, ...row}));
const run = line => { const {core} = session.execute(lines[line]); return core?.success ? core.result : core?.error ?? "not executed"; };
const dim = () => world.getDimension("overworld");
const one = tag => dim().getEntities({tags: [tag]});
const items = at => dim().getEntities({type: "minecraft:item"}).filter(e => Math.abs(e.location.x - at - 0.5) < 3.5).map(e => e.nameTag || e.getComponent("minecraft:item").itemStack.typeId);
async function test() {
  await layFloor(dim(), "fill 0 -60 0 63 -50 0 stone"); dim().runCommand("fill 0 -60 1 63 -50 4 air"); dim().runCommand("fill 0 -61 1 63 -61 4 stone");
  out("setup", {results: ${JSON.stringify(setup)}.map(run)});
  // An objective that the runtime does not manage, and an item that lay there before.
  const raw = world.scoreboard.addObjective("raw", "raw");
  await system.waitTicks(5);
  dim().spawnItem(new ItemStack("minecraft:painting", 1), {x: cases.wall.x + 0.5, y: -59, z: 2.5}).nameTag = "earlier";
  const old = {};
  for (const name in cases) {
    const entity = one(name)[0];
    old[name] = entity.id; raw.setScore(entity, 3); entity.nameTag = name; entity.setDynamicProperty("test:p", name);
  }
  await system.waitTicks(20);
  const results = {}, seen = {};
  for (const name in cases) {
    if (cases[name].before) dim().runCommand(cases[name].before);
    results[name] = cases[name].change.map(run);
    seen[name] = [one(name).length];
  }
  out("change", results);
  // Registered after the runtime's own interval, so it sees what the commands of each tick see.
  const watch = system.runInterval(() => { for (const name in cases) seen[name].push(one(name).length); }, 1);
  await system.waitTicks(150);
  system.clearRun(watch);
  for (const name in cases) {
    const all = one(name), entity = all[0];
    out(name, {count: all.length, items: items(cases[name].x), gaps: seen[name].filter(n => n !== 1).length, oldScore: session.state.scores.get(old[name], "s") ?? null, ...(entity && {
      sameId: entity.id === old[name], variant: JSON.parse(entity.getDynamicProperty("je2be:painting")).variant, x: entity.location.x - cases[name].x, y: entity.location.y + 58,
      tags: entity.getTags().sort(), name: entity.nameTag, property: entity.getDynamicProperty("test:p"), raw: raw.getScore(entity), native: world.scoreboard.getObjective("s").getScore(entity),
      read: run(cases[name].read.score), selected: run(cases[name].read.selected)})});
  }
  out("second", {count: one("second").length});
  out("done", {consistent: session.isConsistent});
}
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "test:painting") return;
  (async () => { while (!session) await system.waitTicks(1); await test(); })().catch(error => out("error", {error: String(error) + error.stack}));
});`;

it("keeps the scores of a painting whose variant changes, and the painting itself when the variant does not fit", async () => {
  const dir = mkdtempSync(join(paths.servers, "paintings-")), pack = join(dir, "pack");
  let bds: BedrockServer | undefined;
  try {
    mkdirSync(join(pack, "scripts"), {recursive: true});
    mkdirSync(join(pack, "structures/je2be"), {recursive: true});
    for (const [id, bytes] of paintingStructures()) if (!id.includes("bomb")) writeFileSync(join(pack, "structures/je2be", `${id.slice("je2be:".length)}.mcstructure`), bytes);
    cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
    writeFileSync(join(pack, "scripts/data.js"), "export const objectives = []; export const entities = [];\n");
    writeFileSync(join(pack, "scripts/storage.js"), "export const storage = [];\n");
    writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks = {schemaVersion: 1, packs: []};\n");
    writeFileSync(join(pack, "scripts/observer.js"), observer);
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({format_version: 2,
      header: {name: "painting test", description: "#1200", uuid: "b0b0e2f3-4f1c-4d8d-9c3c-0d6d7f1f1201", version: [0, 1, 0], min_engine_version: [1, 26, 70]},
      modules: [{type: "script", language: "javascript", uuid: "b0b0e2f3-4f1c-4d8d-9c3c-0d6d7f1f1202", version: [0, 1, 0], entry: "scripts/observer.js"}],
      dependencies: [{module_name: "@minecraft/server-ui", version: "2.0.0"}, {module_name: "@minecraft/server", version: SCRIPT_API_VERSION}]}));
    bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 15]});
    bds.console("scriptevent test:painting run");
    await bds.waitForLog(line => /PAINTING_TEST .*"kind":"(?:done|error)"/.test(line), 60_000, "paintings");
    const rows = Object.fromEntries(jsonLines<Record<string, any>>(bds.log, "PAINTING_TEST").map(({kind, ...row}) => [kind, row]));
    expect(rows.error).toBeUndefined();
    const kept = (name: string) => ({count: 1, items: [], gaps: 0, oldScore: null, sameId: false, variant: "minecraft:kebab", x: 0.5, y: 0.5, tags: [name], name, property: name, raw: 3, native: 7, read: 7, selected: 1});
    expect(rows.fits).toEqual({...kept("fits"), variant: "minecraft:graham", y: 1});
    // What later commands of the same tick wrote stays, and so does the item that lay there before.
    expect(rows.wall).toEqual({...kept("wall"), items: ["earlier"], tags: ["late", "wall"], native: 9, read: 9});
    expect(rows.block).toEqual(kept("block"));
    expect(rows.other).toEqual(kept("other"));
    expect(rows.second.count).toBe(1);
    expect(rows.twice).toEqual(kept("twice"));
    expect(rows.killed.count).toBe(0);
    // Without its own wall the old painting falls too, as in Java.
    expect(rows.bare).toMatchObject({count: 0, items: ["minecraft:painting"]});
    expect(rows.change.missing).toEqual([expect.stringContaining("Structure does not exist")]);
    expect(rows.missing).toEqual({...kept("missing"), sameId: true, oldScore: 7});
    expect(rows.done.consistent).toBe(true);
  } finally {
    await bds?.stop();
    rmSync(dir, {recursive: true, force: true});
  }
});
