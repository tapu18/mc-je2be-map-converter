import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectWarnings, convertWorld, javaGrammarSources, loadRewriteContext, setupJavaGrammar } from "@je2be/converter";
import { CommandParser, rewriteCommand, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { expect, it } from "vitest";
import { BedrockServer } from "./bedrock.ts";
import { paths, repoRoot } from "./paths.ts";
import { probe } from "./runtime-probe.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {
  chunker: {version: string}; java: {version: string};
};
const placed = 'summon mannequin 3.5 -50 4.5 {Tags:["placed"],Rotation:[37f,-12f],pose:"crouching",immovable:1b,Invulnerable:1b,attributes:[{id:"minecraft:scale",base:1.2d}],profile:{name:"Synthetic"},equipment:{mainhand:{id:"minecraft:netherite_boots",count:1}}}';
const ordinary = 'summon mannequin 6.5 -50 4.5 {Tags:["ordinary"],Rotation:[62f,13f],pose:"standing",immovable:1b,Invulnerable:1b}';
const macro = 'function probe:macro {skin:[I;1,2,3,4],pose:"crouching"}';
const select = "execute as @e[type=mannequin] at @s if block ~ ~-1 ~ gold_block run scoreboard players add selected observed 1";
const update = 'execute as @e[type=mannequin,tag=ordinary] run data merge entity @s {pose:"crouching",equipment:{mainhand:{id:"minecraft:netherite_boots",count:1,components:{"minecraft:enchantment_glint_override":true}}}}';
const clear = 'data merge entity @e[type=mannequin,tag=placed,limit=1] {pose:"standing",equipment:{mainhand:{id:"minecraft:air",count:1}}}';
const kill = "kill @e[type=mannequin]";
const datapack = {functions: {
  "probe:spawn": [ordinary, macro],
  "probe:macro": ['$summon mannequin 9.5 -50 4.5 {Tags:["macro"],pose:"$(pose)",profile:{id:$(skin)}}'],
  "probe:select": [select, "execute store result score pitch observed run data get entity @e[type=mannequin,tag=placed,limit=1] Rotation[1] 1"],
  "probe:update": [update],
  "probe:clear": [clear],
  "probe:kill": [kill],
  "probe:approximations": [
    'summon mannequin 1.5 -50 4.5 {pose:"sleeping",attributes:[{id:"minecraft:scale",base:2d}],equipment:{head:{id:"minecraft:iron_helmet"},mainhand:{id:"minecraft:netherite_boots",components:{"minecraft:enchantment_glint_override":true}}}}',
    'data merge entity @e[type=mannequin,limit=1] {pose:"swimming",equipment:{offhand:{id:"minecraft:shield"}}}',
  ],
}};

const operations = ["probe:spawn", "probe:select", "probe:update", "probe:clear", "probe:kill"];
interface Snapshot {
  id: string;
  tag: string;
  pos: number[];
  rot: number[];
  pose: string;
  scale: number;
  boots: boolean;
  score?: number;
}

it("converts saved, ordinary and macro mannequins with type selection, NBT updates and restart", async () => {
  const work = mkdtempSync(join(paths.servers, "mannequin-convert-"));
  let bds: BedrockServer | undefined;
  try {
    const grammar = javaGrammarSources().find(source => source.version === config.java.version);
    if (!grammar) throw Error("fixed Java grammar source missing");
    await setupJavaGrammar(grammar);
    const java = await startScenarioJava(datapack);
    const input = join(work, "java");
    const javaState = async (tag: string) => {
      const get = (key: string) => java.exec(`data get entity @e[type=mannequin,tag=${tag},limit=1] ${key}`);
      const vector = async (key: string) => (await get(key)).split(" has the following entity data: ")[1]!
        .replace(/[\[\]df]/g, "").split(", ").map(Number);
      return {tag, pos: await vector("Pos"), rot: await vector("Rotation"),
        pose: (await get("pose")).split('"')[1], boots: (await get("equipment.mainhand.id")).includes('"minecraft:netherite_boots"')};
    };
    let before: Awaited<ReturnType<typeof javaState>>[], after: typeof before;
    try {
      await loadScenarioDatapack(java, datapack, []);
      for (const x of [3, 6, 9, 12]) expect(await java.exec(`setblock ${x} -51 4 gold_block`)).toContain("Changed");
      expect(await java.exec(placed)).toContain("Summoned");
      expect(await java.exec('summon armor_stand 12.5 -50 4.5 {Tags:["stand"],NoGravity:1b}')).toContain("Summoned");
      await java.exec("scoreboard objectives add observed dummy");
      await java.exec("scoreboard players set @e[tag=placed,limit=1] observed 17");
      await java.dump({});
      cpSync(java.worldDirectory, input, {recursive: true});
      for (const command of [ordinary, macro]) expect(await java.exec(command)).toMatch(/Summoned|Running function/);
      before = [];
      for (const tag of ["macro", "ordinary", "placed"]) before.push(await javaState(tag));
      await java.exec(select);
      expect(await java.exec("scoreboard players get selected observed")).toContain("3");
      for (const command of [update, clear]) expect(await java.exec(command)).toContain("Modified");
      after = [];
      for (const tag of ["macro", "ordinary", "placed"]) after.push(await javaState(tag));
      expect(await java.exec(kill)).toContain("3");
      expect(await java.exec("execute if entity @e[type=armor_stand,tag=stand]")).toContain("Count: 1");
    } finally { await java.stop(); }

    const out = join(work, "converted");
    const report = convertWorld(input, out, {java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`),
      rewrite: {commandsJson: paths.commandsReport, blocksJson: paths.blocksReport, mappingsJson: paths.mappings}});
    expect(report.entities.skipped).toEqual([]);
    expect(report.entities.fields).toEqual(expect.arrayContaining([expect.objectContaining({type: "minecraft:mannequin", field: "profile"})]));
    const warningDetails = collectWarnings(report).map(warning => warning.detail).join("\n");
    for (const detail of ["UUID skins", "unsupported mannequin pose", "base scales 1 and 1.2", "追加データを省略", "immovable", "Invulnerable", "equipment.head", "equipment.offhand"]) {
      expect(warningDetails).toContain(detail);
    }
    const resource = join(out, "resource_packs", "je2be_mannequin");
    const manifest = JSON.parse(readFileSync(join(resource, "manifest.json"), "utf8"));
    expect(JSON.parse(readFileSync(join(out, "world_resource_packs.json"), "utf8")))
      .toContainEqual({pack_id: manifest.header.uuid, version: manifest.header.version});
    const client = JSON.parse(readFileSync(join(resource, "entity", "mannequin.entity.json"), "utf8"))["minecraft:client_entity"].description;
    expect(readFileSync(join(resource, client.textures.default + ".png")).subarray(1, 4).toString()).toBe("PNG");

    const artifacts = process.env.JE2BE_ACCEPTANCE_ARTIFACTS;
    if (artifacts) {
      mkdirSync(artifacts, {recursive: true});
      execFileSync(process.execPath, [join(repoRoot, "packages/converter/src/cli.ts"), "convert", input,
        "--out", join(artifacts, "mannequin-1053.mcworld")], {timeout: 600_000, stdio: "inherit"});
    }
    const pack = join(out, "behavior_packs", "je2be_init");
    const manifestPath = join(pack, "manifest.json");
    const behavior = JSON.parse(readFileSync(manifestPath, "utf8"));
    expect(behavior.dependencies).toContainEqual({uuid: manifest.header.uuid, version: manifest.header.version});
    behavior.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(behavior));
    const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
    const runs = Object.fromEntries(operations.map(operation => {
      const command = `function ${operation}`;
      const parsed = parser.parse(command);
      if (!parsed.ok) throw Error(parsed.error.message);
      return [operation, serializeCommandIR({grammarVersion: config.java.version, textFormat: "snbt", ir: toCommandIR(command, parsed.nodes)})];
    }));
    writeFileSync(join(pack, "scripts", "probe.js"), `
import { session, deserializeCommandIR } from "./main.js";
import { system, world } from "@minecraft/server";
system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:probe") return;
  const req = JSON.parse(event.message);
  try {
    const dim = world.getDimension("overworld");
    if (req.op === "retry") {
      world.setDynamicProperty("je2be:initialized", undefined);
      world.setDynamicProperty("je2be:entity_progress", undefined);
    }
    const result = req.op === "run" ? session.execute(deserializeCommandIR(${JSON.stringify(runs)}[req.command]).document.ir).core
      : dim.getEntities({type: "je2be:mannequin"}).map(e => {
        const {x,y,z} = e.location, rot = e.getRotation(), tag = e.getTags()[0];
        let boots = false;
        try { boots = e.runCommand("testfor @s[hasitem={item=netherite_boots,location=slot.weapon.mainhand}]").successCount === 1; } catch {}
        return {id: e.id, tag, pos:[x,y,z], rot:[rot.y,e.getDynamicProperty("je2be:mannequin_pitch") ?? 0], pose:e.getProperty("je2be:pose"),
          scale:Number(e.getComponent("minecraft:scale").value.toFixed(2)), boots,
          score:e.scoreboardIdentity && world.scoreboard.getObjective("observed").getScore(e.scoreboardIdentity)};
      }).sort((a,b) => a.tag.localeCompare(b.tag));
    console.warn("JE2BE_PROBE " + JSON.stringify({id: req.id, ok: true, result}));
  } catch (error) { console.warn("JE2BE_PROBE " + JSON.stringify({id: req.id, ok: false, error: String(error)})); }
});`);

    bds = await BedrockServer.start({world: out, worldSettings: "preserve", betaApis: false});
    const initialized = await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "converted world initialized");
    expect(initialized, bds.log.filter(line => /mannequin|ERROR/.test(line)).join("\n")).toContain("2 entity placements, 0 entity errors");
    const run = (command: string) => probe(bds!, "run", {command});
    const snapshot = () => probe<Snapshot[]>(bds!, "snapshot");
    await expect.poll(snapshot).toEqual([expect.objectContaining({...before[2], score: 17, scale: 1.2})]);
    await run("probe:spawn");
    await expect.poll(snapshot).toEqual(before.map(entry => expect.objectContaining(entry)));
    await run("probe:select");
    expect((await bds.exec("scoreboard players test selected observed 3 3")).ok).toBe(true);
    expect((await bds.exec("scoreboard players test pitch observed -12 -12")).ok).toBe(true);
    await run("probe:update");
    await run("probe:clear");
    await expect.poll(snapshot).toEqual(after.map(entry => expect.objectContaining(entry)));
    const changed = await snapshot();
    await probe(bds, "retry");
    bds = await bds.restart();
    await bds.waitForLog(line => line.includes("2 entity placements, 0 entity errors"), 30_000, "saved placement retried");
    await expect.poll(snapshot, {timeout: 30_000}).toEqual(changed);
    const context = loadRewriteContext({commandsJson: paths.commandsReport, blocksJson: paths.blocksReport, mappingsJson: paths.mappings}, "snbt");
    const native = rewriteCommand("execute as @e[type=mannequin,tag=macro] at @s if block ~ ~-1 ~ gold_block run tag @s add native_selected", context);
    if (native.status !== "rewritten") throw Error(JSON.stringify(native));
    expect((await bds.exec(native.command)).result?.successCount).toBe(1);
    expect((await bds.exec("testfor @e[type=je2be:mannequin,tag=native_selected]")).result?.successCount).toBe(1);
    await run("probe:kill");
    await expect.poll(snapshot, {timeout: 10_000}).toEqual([]);
    expect((await bds.exec("testfor @e[type=armor_stand,tag=stand]")).ok).toBe(true);
  } finally {
    await bds?.stop();
    rmSync(work, {recursive: true, force: true});
  }
}, 180_000);
