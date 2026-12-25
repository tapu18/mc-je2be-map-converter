import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack, jsonLines } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";

// #1423: what a script can learn about the block of a falling block that fell by itself, and whether a copy tells it sooner.
// JE2BE_KIND_RECORD=1 rewrites results.bedrock.json.
const resultsFile = new URL("./results.bedrock.json", import.meta.url);
const script = `
import { system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const out = (name, value) => console.warn("KIND_ROW " + JSON.stringify({name, value}));
const at = (x, y, z) => dim().getBlock({x, y, z}).typeId.slice(10);
const falling = () => dim().getEntities({type: "minecraft:falling_block"});
const items = () => dim().getEntities({type: "minecraft:item"}).map(e => e.getComponent("minecraft:item").itemStack.typeId);
world.afterEvents.entitySpawn.subscribe(({entity, cause}) => {
  if (!entity.isValid || entity.typeId !== "minecraft:falling_block" || entity.location.x > 12) return;
  const {x, y, z} = entity.location, cell = [Math.floor(x), Math.floor(y + .5), Math.floor(z)];
  out("spawn " + cell.join(" "), {cause, block: at(...cell), above: at(cell[0], cell[1] + 1, cell[2]), key: entity.localizationKey, name: entity.nameTag, components: entity.getComponents().map(c => c.typeId), tags: entity.getTags()});
});
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "probe:kind") return;
  (async () => {
    dim().runCommand("setblock 10 -20 4 stone");
    dim().runCommand("setblock 10 -19 4 sand"); dim().runCommand("setblock 10 -18 4 red_sand");
    dim().runCommand("setblock 34 -21 10 stone");
    await system.waitTicks(10);
    dim().runCommand("setblock 4 -20 4 sand");
    dim().runCommand("setblock 10 -20 4 air");
    await system.waitTicks(6);
    // A copy of the entity from a structure: killed at once, and landing on a stone beside it.
    dim().runCommand("setblock 20 -20 4 red_sand");
    await system.waitTicks(3);
    const entity = falling().find(e => e.location.x === 20.5), {x, y, z} = entity.location, cell = {x: Math.floor(x), y: Math.floor(y), z: Math.floor(z)};
    world.structureManager.createFromWorld("probe:kind", dim(), cell, cell, {includeBlocks: false, saveMode: "Memory"});
    world.structureManager.place("probe:kind", dim(), {x: 24, y: -10, z: 10}, {includeBlocks: false});
    const copy = falling().find(e => e.location.x === 24.5);
    out("copy", {placed: !!copy, killed: copy.kill(), items: items()});
    world.structureManager.place("probe:kind", dim(), {x: 34, y: -20, z: 10}, {includeBlocks: false});
    let ticks = 0;
    while (at(34, -20, 10) === "air" && ticks < 40) { await system.waitTicks(1); ticks++; }
    out("landed copy", {block: at(34, -20, 10), withinThreeTicks: ticks <= 3});
  })().catch(e => out("error", e + e.stack)).finally(() => console.warn("KIND_DONE"));
});
`;

it("does not tell which block falls, neither by the entity nor by where it was", async () => {
  const pack = createDataPack({});
  try {
    const path = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.modules.push({ type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0] });
    manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }];
    writeFileSync(path, JSON.stringify(manifest));
    mkdirSync(join(pack, "scripts"));
    writeFileSync(join(pack, "scripts/main.js"), script);
    const bds = await BedrockServer.start({ behaviorPacks: [pack], tickingArea: [0, 0, 63, 63] });
    try {
      bds.console("scriptevent probe:kind x");
      await bds.waitForLog(line => line.includes("KIND_DONE"), 60_000, "probe");
    } finally { await bds.stop(); }
    const rows = Object.fromEntries(jsonLines<{ name: string; value: unknown }>(bds.log, "KIND_ROW").map(({ name, value }) => [name, value]).sort());
    if (process.env.JE2BE_KIND_RECORD) writeFileSync(resultsFile, "{\n" + Object.entries(rows).map(([key, value]) => ` ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n") + "\n}\n");
    expect(rows).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 120_000);
