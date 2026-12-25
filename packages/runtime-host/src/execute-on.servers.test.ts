import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { buildMcstructure, CommandParser, predicateProblems, readPredicate, toCommandIR } from "@je2be/core";
import { expect, it } from "vitest";
import { jsonLines, waitForLog, writeStructure } from "../../bridge/src/poc-kit.ts";

const entityPredicate = (predicate: unknown) => ({type: "minecraft:entity_properties", entity: "this", predicate});
// The vehicle and passenger conditions of predicates read the same relationships (#914).
const predicates = {
  "probe:mounted": entityPredicate({"minecraft:vehicle": {}}),
  "probe:mounted_boat": entityPredicate({"minecraft:vehicle": {"minecraft:nbt": '{Tags:["boat"]}'}}),
  "probe:mounted_cow": entityPredicate({"minecraft:vehicle": {"minecraft:entity_type": "minecraft:cow"}}),
  "probe:carries_second": entityPredicate({"minecraft:passenger": {"minecraft:nbt": '{Tags:["second"]}'}}),
  "probe:carries_cow": entityPredicate({"minecraft:passenger": {"minecraft:entity_type": "minecraft:cow"}}),
};
const compiled = Object.entries(predicates).map(([id, raw]) => [id, readPredicate(raw)] as const);
for (const [id, predicate] of compiled) if (predicateProblems(predicate).length) throw Error(`${id}: ${predicateProblems(predicate).join()}`);
const relations = {
  mounted: "as @e[tag=first] if predicate probe:mounted",
  mountedBoat: "as @e[tag=first] if predicate probe:mounted_boat",
  mountedCow: "as @e[tag=first] if predicate probe:mounted_cow",
  notMounted: "as @e[tag=boat] if predicate probe:mounted",
  carriesSecond: "as @e[tag=boat] if predicate probe:carries_second",
  carriesCow: "as @e[tag=boat] if predicate probe:carries_cow",
  carriesNone: "as @e[tag=first] if predicate probe:carries_second",
  passengers: "as @e[tag=boat] on passengers",
  first: "as @e[tag=boat] on passengers if entity @s[tag=first]",
  second: "as @e[tag=boat] on passengers if entity @s[tag=second]",
  chain: "as @e[tag=boat] on passengers on vehicle if entity @s[tag=boat]",
  vehicle: "as @e[tag=first] on vehicle if entity @s[tag=boat]",
  noController: "as @e[tag=boat] on controller",
  leasher: "as @e[tag=leashed] on leasher if entity @s[tag=leasher]",
  origin: "as @e[tag=projectile] on origin if entity @s[tag=origin]",
  owner: "as @e[tag=pet] on owner if entity @s[tag=owner]",
  target: "as @e[tag=hunter] on target if entity @s[tag=prey]",
  missing: "as @e[tag=second] on passengers",
  noExecutor: "on passengers",
  position: "positioned 1 90 1 as @e[tag=first] on vehicle if entity @e[tag=origin,distance=..1]",
  dimension: "in minecraft:the_nether as @e[tag=first] on vehicle if dimension minecraft:the_nether",
};
const commands = [
  ...Object.entries(relations).map(([key, steps]) => `execute ${steps} run scoreboard players add #${key} probe 1`),
  "execute store success score #emptyStore probe on passengers run scoreboard players set #emptyStore probe 1",
];
const keys = [...Object.keys(relations), "emptyStore"];
const resetScores = keys.map(key => `scoreboard players set #${key} probe 0`);
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), {textFormat: "snbt"});
const parse = (line: string) => {
  const parsed = parser.parse(line);
  if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`);
  return toCommandIR(line, parsed.nodes);
};

async function recordJava() {
  const work = mkdtempSync(join(tmpdir(), "je2be-execute-on-pack-")), pack = join(work, "relations");
  mkdirSync(join(pack, "data", "probe", "predicate"), {recursive: true});
  writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({pack: {description: "relations", min_format: 121, max_format: 121}}));
  for (const [id, raw] of Object.entries(predicates)) writeFileSync(join(pack, "data", "probe", "predicate", id.slice("probe:".length) + ".json"), JSON.stringify(raw));
  const java = await JavaServer.start({datapacks: [pack], initialEnabledPacks: ["vanilla", "file/relations"]}).finally(() => rmSync(work, {recursive: true, force: true}));
  try {
    await java.exec("tick freeze");
    for (const line of [
      "difficulty normal",
      "gamerule minecraft:spawn_mobs false",
      "fill 0 89 0 30 89 15 stone",
      'summon oak_boat 8 90 3 {Tags:["boat"],Passengers:[{id:"minecraft:chicken",Tags:["first"]},{id:"minecraft:chicken",Tags:["second"]}]}',
      'summon armor_stand 1 90 1 {Tags:["origin","leasher","owner"],UUID:[I;1,2,3,4],NoGravity:1b}',
      'summon arrow 2 90 1 {Tags:["projectile"],Owner:[I;1,2,3,4],NoGravity:1b}',
      'summon wolf 2 90 2 {Tags:["pet"],Owner:[I;1,2,3,4],Sitting:1b}',
      'summon cow 3 90 2 {Tags:["leashed"],leash:{UUID:[I;1,2,3,4]}}',
      "fill 14 90 0 14 94 15 stone",
      'summon iron_golem 18 90 7 {Tags:["hunter"]}',
      'summon zombie 17 90 7 {Tags:["prey"],NoAI:1b}',
      "scoreboard objectives add probe dummy",
      "effect give @e[tag=prey] minecraft:resistance 60 4 true",
    ]) expect(await java.exec(line), line).not.toMatch(/Unknown|Incorrect|Invalid|Unable/);
    await java.exec("tick step 30");
    // The positive target query proves the AI has selected the intended entity before recording.
    const targetQuery = "execute as @e[tag=hunter] on target if entity @s[tag=prey]";
    let targetResult: string;
    for (let attempt = 0; ; attempt++) {
      targetResult = await java.exec(targetQuery);
      if (targetResult.includes("Test passed") || attempt === 40) break;
      await delay(50);
    }
    expect(targetResult).toContain("Test passed");
    for (const command of [...resetScores, ...commands]) await java.exec(command);
    const scores = [];
    for (const key of keys) {
      const score = await java.exec(`scoreboard players get #${key} probe`);
      const match = /has (-?\d+)/.exec(score);
      expect(match, score).not.toBeNull();
      scores.push(Number(match![1]));
    }
    return scores;
  } finally {
    await java.stop();
  }
}

it("compares execute on relationships and fork context on Java and BDS", async () => {
  const javaScores = await recordJava();
  expect(Object.fromEntries(keys.map((key, i) => [key, javaScores[i]]))).toEqual({
    mounted: 1, mountedBoat: 1, mountedCow: 0, notMounted: 0, carriesSecond: 1, carriesCow: 0, carriesNone: 0,
    passengers: 2, first: 1, second: 1, chain: 2, vehicle: 1, noController: 0,
    leasher: 1, origin: 1, owner: 1, target: 1, missing: 0, noExecutor: 0, position: 1, dimension: 1, emptyStore: 0,
  });

  const root = mkdtempSync(join(tmpdir(), "je2be-execute-on-"));
  try {
    writeInitPack(root);
    const pack = join(root, "behavior_packs", "je2be_init");
    const main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    writeStructure(pack, "empty", buildMcstructure({size: [1, 2, 1], blocks: []}));
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { register } from "@minecraft/server-gametest";
import { RuntimeSession } from "./runtime.js";

register("je2be", "relation_player", test => {
  test.spawnSimulatedPlayer({x:0,y:0,z:0}, "OwnerProbe").addTag("owner");
  console.warn("RELATION_PLAYER_READY");
}).structureName("je2be:empty").maxTicks(5000);

system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "je2be:relation_probe") return;
  try {
    const dimension = world.getDimension("overworld");
    const spawn = (type, tag, x, z) => {
      const entity = dimension.spawnEntity("minecraft:" + type, {x, y:90, z});
      entity.addTag(tag);
      return entity;
    };
    const mount = (vehicle, rider) => {
      if (!vehicle.getComponent("minecraft:rideable")?.addRider(rider)) throw Error("ride failed: " + vehicle.typeId + " <- " + rider.typeId);
    };
    const boat = spawn("boat", "boat", 8.5, 3.5);
    mount(boat, spawn("chicken", "first", 8.5, 3.5));
    mount(boat, spawn("chicken", "second", 8.5, 3.5));
    const origin = spawn("armor_stand", "origin", 1.5, 1.5);
    const projectile = spawn("arrow", "projectile", 1.5, 1.5);
    projectile.getComponent("minecraft:projectile").owner = origin;
    const owner = world.getPlayers({name:"OwnerProbe"})[0];
    owner.addTag("leasher");
    owner.teleport({x:3.5,y:90,z:3.5});
    spawn("cow", "leashed", 3.5, 2.5).getComponent("minecraft:leashable").leashTo(owner);
    const pet = spawn("wolf", "pet", 2.5, 3.5);
    if (!pet.getComponent("minecraft:tameable").tame(owner)) throw Error("tame failed");
    const runtime = new RuntimeSession();
    for (const [name, predicate] of ${JSON.stringify(compiled)}) runtime.state.predicates.definitions.set(name, predicate);
    const run = command => runtime.execute(command).core;
    run(${JSON.stringify(parse("scoreboard objectives add probe dummy"))});
    const keys = ${JSON.stringify(keys)};
    for (const command of ${JSON.stringify([...resetScores, ...commands].map(parse))}) run(command);
    const scores = keys.map(key => runtime.state.scores.get("#" + key, "probe"));
    const nativeSyntaxRejected = ["attacker","controller","leasher","origin","owner","passengers","target","vehicle"].every(relation => {
      try {
        dimension.runCommand("execute on " + relation + " run say probe");
        return false;
      } catch (error) {
        return /Syntax error.*"on"/i.test(String(error));
      }
    });
    const controlled = spawn("boat", "controlled", 3.5, 3.5);
    mount(controlled, owner);
    mount(controlled, spawn("chicken", "other", 3.5, 3.5));
    const controller = run(${JSON.stringify(parse("execute as @e[tag=controlled] on controller if entity @s[tag=owner]"))});
    const target = run(${JSON.stringify(parse("execute on target run scoreboard players add #target probe 1"))});
    const attacker = run(${JSON.stringify(parse("execute as @e[tag=pet] on attacker run scoreboard players add #missing probe 1"))});
    console.warn("RELATION_RESULT " + JSON.stringify({scores, controller, attacker, target, nativeSyntaxRejected}));
  } catch (error) {
    console.warn("RELATION_RESULT " + JSON.stringify({error: String(error)}));
  }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 89 0 31 100 15 relation_probe");
      await bds.exec("difficulty normal");
      await bds.exec("gamerule doMobSpawning false");
      // `fill` places nothing until every chunk of its range is loaded (#1464).
      await expect.poll(async () => (await bds.exec("fill 0 89 0 30 89 15 stone")).result?.successCount, {timeout: 20_000}).toBe(1);
      expect((await bds.exec("fill 14 90 0 14 94 15 stone")).result?.successCount).toBe(1);
      await bds.exec("gametest run je2be:relation_player");
      await waitForLog(bds.log, line => line.includes("RELATION_PLAYER_READY"));
      bds.console("scriptevent je2be:relation_probe");
      await waitForLog(bds.log, line => line.includes("RELATION_RESULT ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [result] = jsonLines<{scores: number[]}>(bds.log, "RELATION_RESULT");
      expect(result).toMatchObject({
        scores: keys.map((key, i) => key === "target" ? 0 : javaScores[i]), nativeSyntaxRejected: true,
        // Without an executor there is nothing to resolve, as in Java. Mobs have neither relation (#1064).
        target: {success: false, error: "no execution targets"},
        controller: {success: true, result: 1},
        attacker: {success: false, error: "unsupported execute on attacker (stable Script API)"},
      });
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
