import AdmZip from "adm-zip";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { collectWarnings, convertWorld } from "@je2be/converter";
import { CommandParser, displayModelProperty, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { BedrockServer } from "./bedrock.ts";
import { paths } from "./paths.ts";
import { probe } from "./runtime-probe.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";
import { scenarioJavaVersion } from "./scenario/java-version.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}; java: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const commands = ["function models:spawn", "function models:switch", "function models:hide"];
// 2×2 pixels of one color.
const red = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGM4wcDwH4QZYAwAPsQHHeS7nmkAAAAASUVORK5CYII=", "base64");
const blue = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR4nGNgYDjxH4KhDAA4hAcdWfMf1AAAAABJRU5ErkJggg==", "base64");

/** A pack in the form of Java 1.20.4: `overrides` in an overlay, one model for each number. */
function resourcePack(): Buffer {
  const zip = new AdmZip();
  const add = (path: string, value: unknown) => zip.addFile(path, Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)));
  const model = (texture: string, height: number) => ({textures: {all: `models:${texture}`}, elements: [{from: [0, 0, 0], to: [16, height, 16],
    faces: Object.fromEntries(["north", "south", "east", "west", "up", "down"].map(face => [face, {texture: "#all"}]))}]});
  add("pack.mcmeta", {pack: {pack_format: 34, supported_formats: [22, 34], description: "models"}, overlays: {entries: [{directory: "old", formats: 22}]}});
  add("old/assets/minecraft/models/item/shield.json", {parent: "builtin/entity", overrides: [
    {predicate: {custom_model_data: 1}, model: "models:red"}, {predicate: {custom_model_data: 2}, model: "models:blue"}, {predicate: {custom_model_data: 3}, model: "models:broken"},
  ]});
  add("assets/models/models/red.json", model("red", 4));
  add("assets/models/models/blue.json", model("blue", 8));
  add("assets/models/models/broken.json", model("broken", 16));
  add("assets/models/textures/red.png", red);
  add("assets/models/textures/blue.png", blue);
  add("assets/models/textures/broken.png", Buffer.from("not an image"));
  return zip.toBuffer();
}

it("shows and switches the models of the resource pack bundled with a Java 1.20.4 world (#1639)", async () => {
  const shield = (data: number) => `item:{id:"minecraft:shield",Count:1b,tag:{CustomModelData:${data}}}`;
  const datapack = {functions: {
    "models:spawn": [`summon item_display 6 -50 8 {Tags:["summoned"],${shield(2)}}`, "return 1"],
    "models:switch": [
      "data modify entity @e[tag=saved,limit=1] item.tag.CustomModelData set value 2",
      "data modify entity @e[tag=summoned,limit=1] item.tag.CustomModelData set value 1",
      "return 1",
    ],
    "models:hide": ["data modify entity @e[tag=saved,limit=1] item.tag.CustomModelData set value 3", "return 1"],
  }};
  const dir = mkdtempSync(join(paths.servers, "resource-pack-models-"));
  let bds: BedrockServer | undefined;
  try {
    const version = await scenarioJavaVersion({version: "1.20.4"});
    const java = await startScenarioJava(datapack, version);
    const world = java.worldDirectory, out = join(dir, "converted");
    try {
      await loadScenarioDatapack(java, datapack, [], version);
      expect(await java.exec(`summon item_display 4 -50 8 {Tags:["saved"],${shield(1)},transformation:{translation:[0f,1f,0f],scale:[2f,2f,2f],left_rotation:[0f,0f,0f,1f],right_rotation:[0f,0f,0f,1f]}}`)).toContain("Summoned");
      await java.dump({});
    } finally { await java.stop(); }
    writeFileSync(join(world, "resources.zip"), resourcePack());

    const report = convertWorld(world, out, {java: paths.java, chunkerJar, rewrite: {commandsJson: paths.commandsReport, blocksJson: paths.blocksReport, mappingsJson: paths.mappings}});
    const warnings = collectWarnings(report);
    expect(warnings.filter(({detail}) => detail?.includes("生成対象外"))).toEqual([]);
    expect(warnings.map(({code}) => code)).toContain("WORLD_RESOURCE_PACK");

    const resource = join(out, "resource_packs", "je2be_display");
    const client = JSON.parse(readFileSync(join(resource, "entity/item_display.entity.json"), "utf8"))["minecraft:client_entity"].description;
    const geometries = JSON.parse(readFileSync(join(resource, "models/entity/item_display.geo.json"), "utf8"))["minecraft:geometry"] as {description: {identifier: string}; bones: {cubes: unknown[]}[]}[];
    /** The texture and the box that a model number shows. */
    const shown = (model: number | null) => ({
      image: readFileSync(join(resource, `${client.textures[`model_${model}`]}.png`)),
      cube: geometries.find(({description}) => description.identifier === client.geometry[`model_${model}`])!.bones[0]!.cubes[0],
    });

    const pack = join(out, "behavior_packs", "je2be_init"), manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
    const runs = Object.fromEntries(commands.map(command => {
      const parsed = parser.parse(command);
      if (!parsed.ok) throw Error(parsed.error.message);
      return [command, serializeCommandIR({grammarVersion: config.java.version, textFormat: "snbt", ir: toCommandIR(command, parsed.nodes)})];
    }));
    writeFileSync(join(pack, "scripts", "probe.js"), `
import { session, deserializeCommandIR } from "./main.js";
import { system, world } from "@minecraft/server";
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:probe") return;
  const req = JSON.parse(event.message);
  let ok = true, result, error;
  try {
    result = req.op === "run" ? session.execute(deserializeCommandIR(${JSON.stringify(runs)}[req.command]).document.ir).core
      : Object.fromEntries(world.getDimension("overworld").getEntities({type: "je2be:item_display"}).map(e => [e.getTags()[0], e.getProperty(${JSON.stringify(displayModelProperty)}) ?? null]));
  } catch (e) { ok = false; error = String(e); }
  console.warn("JE2BE_PROBE " + JSON.stringify({id: req.id, ok, result, error}));
});`);

    bds = await BedrockServer.start({world: out, worldSettings: "preserve", betaApis: false});
    await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "converted world initialized");
    const models = () => probe<Record<string, number | null>>(bds!, "models");
    const run = async (command: string) => expect(await probe(bds!, "run", {command})).toMatchObject({success: true});
    await run(commands[0]!);
    const before = await models();
    // The saved display is twice as large and one block up, the summoned one as the model is.
    expect(shown(before.saved!)).toMatchObject({image: red, cube: {origin: [-16, 0, -16], size: [32, 8, 32]}});
    expect(shown(before.summoned!)).toMatchObject({image: blue, cube: {origin: [-8, -8, -8], size: [16, 8, 16]}});

    await run(commands[1]!);
    const after = await models();
    expect(shown(after.saved!)).toMatchObject({image: blue, cube: {origin: [-16, 0, -16], size: [32, 16, 32]}});
    expect(shown(after.summoned!)).toMatchObject({image: red, cube: {origin: [-8, -8, -8], size: [16, 4, 16]}});

    bds = await bds.restart();
    await expect.poll(models, {timeout: 30_000}).toEqual(after);
    await run(commands[2]!);
    expect(await models()).toEqual({...after, saved: 0});
    expect(bds.log.filter(line => /^\[[^\]]+ ERROR\]\s+\[[^\]]+\]/.test(line) || /^\[[^\]]+\]\s*\[error\]/i.test(line))).toEqual([]);
  } finally {
    await bds?.stop();
    rmSync(dir, {recursive: true, force: true});
  }
}, 180_000);
