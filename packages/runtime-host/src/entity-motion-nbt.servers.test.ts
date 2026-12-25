import {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {expect, it} from "vitest";
import {CommandParser, normalizeCommandIR, serializeCommandIR, toCommandIR, type CommandTreeNode} from "@je2be/core";
import {BedrockServer, jsonLines, paths} from "@je2be/bridge";
import {layFloorSource} from "../../bridge/src/poc-kit.ts";
import {fixedJavaVersion, SCRIPT_API_VERSION} from "@je2be/converter";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const commands = {
  objective: "scoreboard objectives add fall dummy",
  store: "execute as @a[tag=fall] store result score @s fall run data get entity @s fall_distance",
  overThreshold: "execute if entity @a[tag=fall,scores={fall=35..}]",
  legacy: "execute as @a[tag=fall] run data get entity @s FallDistance",
  exists: "execute if data entity @a[tag=fall,limit=1] fall_distance",
  legacyAbsent: "execute unless data entity @a[tag=fall,limit=1] FallDistance",
  zero: "execute if entity @a[tag=fall,nbt={fall_distance:0d}]",
  legacyZero: "execute if entity @a[tag=fall,nbt={FallDistance:0f}]",
  oldLegacy: "execute as @a[tag=fall] run data get entity @s FallDistance",
  oldLegacyExists: "execute if data entity @a[tag=fall,limit=1] FallDistance",
  oldLegacyZero: "execute if entity @a[tag=fall,nbt={FallDistance:0f}]",
  sleepTimer: "execute as @a[tag=sleep] run data get entity @s SleepTimer",
  awakeSelector: "execute if entity @a[tag=sleep,nbt={SleepTimer:0s}]",
  sleepingSelector: "execute if entity @a[tag=sleep,nbt=!{SleepTimer:0s}]",
  ifAwake: "execute if data entity @a[tag=sleep,limit=1] {SleepTimer:0s}",
  unlessAwake: "execute unless data entity @a[tag=sleep,limit=1] {SleepTimer:0s}",
  mobAbsent: "execute unless data entity @e[type=armor_stand,limit=1] SleepTimer",
  standFall: "data get entity @e[tag=fall_stand,limit=1] fall_distance",
  teleport: "execute as @a[tag=fall] at @s run tp @s ~ ~-2 ~",
};
// Commands named old* come from a Java 1.21.4 source, where FallDistance was the float field (#1084).
const encoded = Object.entries(commands).map(([name, source]) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  const ir = normalizeCommandIR(toCommandIR(source, parsed.nodes), name.startsWith("old") ? "1.21.4" : fixedJavaVersion);
  if (!ir.ok) throw Error(ir.reason);
  return [name, serializeCommandIR({grammarVersion: fixedJavaVersion, textFormat: "snbt", ir: ir.ir})];
});

const observer = String.raw`
import {Direction, GameMode, system, world} from "@minecraft/server";
import {spawnSimulatedPlayer} from "@minecraft/server-gametest";
import {deserializeCommandIR, session} from "./main.js";
${layFloorSource}
const commands = Object.fromEntries(${JSON.stringify(encoded)}.map(([name, ir]) => [name, deserializeCommandIR(ir).document.ir]));
const run = name => {
  const {core} = session.execute(commands[name]);
  if (core?.error?.startsWith("unsupported")) throw Error(core.error);
  return core?.success ? core.result : null;
};
const dim = () => world.getDimension("overworld");
const out = row => console.warn("MOTION_NBT " + JSON.stringify(row));
const sample = p => ({tick:system.currentTick,y:p.location.y,vy:p.getVelocity().y,onGround:p.isOnGround,falling:p.isFalling,water:p.isInWater,climbing:p.isClimbing});
const score = p => world.scoreboard.getObjective("fall").getScore(p);
const spawn = (name,x,y,z) => spawnSimulatedPlayer({x,y,z,dimension:dim()}, name, GameMode.Survival);

async function probe() {
  while (!session) await system.waitTicks(1);
  await layFloor(dim(), "fill 0 89 0 30 89 30 stone");
  dim().runCommand("gamerule fallDamage false");
  const p = spawn("DropProbe", 8.5, 150, 8.5);
  p.addTag("fall");
  run("objective");
  let high;
  for (let i = 0; i < 65; i++) {
    await system.waitTicks(1);
    run("store");
    const stored = score(p);
    if (i < 4) out({phase:"initial fall", ...sample(p), score:stored});
    if (!high && run("overThreshold") === 1) {
      high = {phase:"high", ...sample(p), score:stored, legacy:run("legacy"), exists:run("exists"), absent:run("legacyAbsent"), oldLegacy:run("oldLegacy"), oldExists:run("oldLegacyExists")};
      out(high);
    }
    if (high && p.isOnGround) {
      out({phase:"ground", ...sample(p), score:stored, zero:run("zero"), legacyZero:run("legacyZero"), oldLegacyZero:run("oldLegacyZero")});
      break;
    }
  }
  const stand = dim().spawnEntity("minecraft:armor_stand", {x:14.5,y:150,z:8.5});
  stand.addTag("fall_stand");
  for (let i = 0; i < 55; i++) {
    await system.waitTicks(1);
    const distance = run("standFall");
    if (distance >= 35) {
      out({phase:"stand", ...sample(stand), distance});
      break;
    }
  }
  stand.remove();
  p.teleport({x:8.5,y:150,z:8.5});
  for (let i = 0; i < 35; i++) {
    await system.waitTicks(1);
    run("store");
    const before = score(p);
    if (before < 10) continue;
    const moved = run("teleport");
    run("store");
    const immediate = score(p);
    await system.waitTicks(1);
    run("store");
    out({phase:"teleport", ...sample(p), moved, before, immediate, after:score(p)});
    break;
  }

  dim().runCommand("fill 18 91 8 18 99 8 water");
  dim().runCommand("fill 24 90 7 24 99 7 stone");
  dim().runCommand('fill 24 90 8 24 99 8 ladder ["facing_direction"=3]');
  for (const [kind,x] of [["water",18.5],["climbing",24.5]]) {
    p.teleport({x,y:90,z:8.5});
    await system.waitTicks(2);
    p.teleport({x,y:121,z:8.5});
    let seen = 0;
    for (let i=0;i<45;i++) {
      await system.waitTicks(1);
      const flags = sample(p);
      run("store");
      if (flags.y < 103 && (flags[kind] || seen)) {
        out({phase:kind, ...flags, score:score(p)});
        if (++seen === 3) break;
      }
    }
  }

  dim().runCommand("gamerule doDaylightCycle false");
  dim().runCommand("time set midnight");
  const bed = () => {
    dim().runCommand('setblock 7 90 8 bed ["direction"=3,"head_piece_bit"=false]');
    dim().runCommand('setblock 8 90 8 bed ["direction"=3,"head_piece_bit"=true]');
  };
  bed();
  dim().spawnEntity("minecraft:armor_stand", {x:12.5,y:90,z:12.5});
  const s = spawn("SleepProbe",7.5,90,6.5);
  s.addTag("sleep");
  await system.waitTicks(3);
  const sleep = phase => out({phase,tick:system.currentTick,sleeping:s.isSleeping,timer:run("sleepTimer"),zero:run("awakeSelector"),nonzero:run("sleepingSelector"),ifZero:run("ifAwake"),unlessZero:run("unlessAwake"),mobAbsent:run("mobAbsent")});
  sleep("awake");
  const useBed = () => s.interactWithBlock({x:7,y:90,z:8},Direction.Up);
  out({phase:"interact", used:useBed()});
  await system.waitTicks(15);
  sleep("before removal");
  dim().runCommand("setblock 7 90 8 air");
  await system.waitTicks(2);
  sleep("after removal");
  bed();
  s.teleport({x:7.5,y:90,z:6.5});
  await system.waitTicks(2);
  out({phase:"interact", used:useBed()});
  for (let i=0;i<120;i++) {
    await system.waitTicks(1);
    if (i < 4 || i === 20 || i >= 97 && i <= 103 || i === 119) sleep("sleep");
  }
  p.disconnect();
  dim().runCommand("gamerule doDaylightCycle true");
  for (let i=0;i<15;i++) {
    await system.waitTicks(1);
    sleep("morning");
  }
  dim().runCommand("time set midnight");
  s.teleport({x:7.5,y:90,z:6.5});
  await system.waitTicks(2);
  out({phase:"interact", used:useBed()});
  for (let i=0;i<125;i++) {
    await system.waitTicks(1);
    if (i >= 94 && i <= 111) sleep("natural");
  }
}
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id === "test:motion_nbt") probe().then(() => out({phase:"done"}), error => out({phase:"error",error:String(error)+error.stack}));
});
`;

it("stores fall distance in the air and reads the bed timer on BDS", async () => {
  const pack = mkdtempSync(join(paths.servers, "motion-nbt-"));
  let bds: BedrockServer | undefined;
  try {
    mkdirSync(join(pack, "scripts"));
    cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
    writeFileSync(join(pack, "scripts/data.js"), "export const objectives = []; export const entities = [];\n");
    writeFileSync(join(pack, "scripts/storage.js"), "export const storage = [];\n");
    writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks = {schemaVersion: 1, packs: []};\n");
    writeFileSync(join(pack, "scripts/observer.js"), observer);
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({format_version: 2,
      header: {name: "motion NBT test", description: "#1058", uuid: "6465d1bf-6571-4399-a516-c8ba8f9798ef", version: [0, 1, 0], min_engine_version: [1, 26, 70]},
      modules: [{type: "script", language: "javascript", uuid: "1e3fc1d5-3e24-4edc-b846-8d8efc53a43b", version: [0, 1, 0], entry: "scripts/observer.js"}],
      dependencies: [{module_name: "@minecraft/server-ui", version: "2.0.0"}, {module_name: "@minecraft/server", version: SCRIPT_API_VERSION},
        {module_name: "@minecraft/server-gametest", version: "1.0.0-beta"}]}));
    bds = await BedrockServer.start({behaviorPacks: [pack], betaApis: true, tickingArea: [0, 0, 31, 31]});
    bds.console("scriptevent test:motion_nbt");
    await bds.waitForLog(line => /MOTION_NBT .*"phase":"(?:done|error)"/.test(line), 45_000, "motion NBT");
    const rows = jsonLines<Record<string, unknown>>(bds.log, "MOTION_NBT");
    if (process.env.JE2BE_MOTION_NBT_PROBE === "1") console.log(rows);
    expect(rows.find(row => row.phase === "error")).toBeUndefined();
    expect(rows.find(row => row.phase === "high")).toMatchObject({onGround:false,exists:1,legacy:null,absent:1,oldExists:1,score:expect.any(Number)});
    // Java 26.3 has no FallDistance; a Java 1.21.4 source reads the float, which floors to the stored score.
    const high = rows.find(row => row.phase === "high") as {score: number; oldLegacy: number};
    expect(high.oldLegacy).toBeGreaterThanOrEqual(35);
    expect(Math.abs(high.oldLegacy - high.score)).toBeLessThanOrEqual(1);
    expect(rows.find(row => row.phase === "stand")).toMatchObject({onGround:false,falling:true});
    expect(rows.find(row => row.phase === "ground")).toMatchObject({score:0,zero:1,legacyZero:null,oldLegacyZero:1});
    const teleport = rows.find(row => row.phase === "teleport");
    expect(teleport).toMatchObject({moved:1,before:10,immediate:10,after:10});
    expect(rows.find(row => row.phase === "water")).toMatchObject({water:true,score:0});
    const climbing = rows.filter(row => row.phase === "climbing");
    expect(climbing).toMatchObject([{climbing:true,score:1}, {climbing:true,score:0}, {climbing:true,score:0}]);
    expect(rows.find(row => row.phase === "awake")).toMatchObject({timer:0,zero:1,nonzero:null,ifZero:1,unlessZero:null,mobAbsent:1});
    expect(rows.find(row => row.phase === "before removal")).toMatchObject({sleeping:true,nonzero:1});
    expect(rows.find(row => row.phase === "after removal")).toMatchObject({sleeping:false,timer:0,zero:1,nonzero:null});
    expect(rows.find(row => row.phase === "sleep" && row.timer === 1)).toMatchObject({sleeping:true,nonzero:1});
    expect(rows.find(row => row.phase === "sleep" && row.timer === 100)).toMatchObject({sleeping:true,zero:null,nonzero:1,ifZero:null,unlessZero:1});
    const morning = rows.filter(row => row.phase === "morning");
    expect(morning.find(row => !row.sleeping)).toMatchObject({timer:101,nonzero:1});
    expect(morning.at(-1)).toMatchObject({sleeping:false,timer:0,zero:1,nonzero:null});
    const natural = rows.filter(row => row.phase === "natural");
    expect(natural.find(row => row.sleeping && row.timer === 99)).toBeDefined();
    expect(natural.find(row => !row.sleeping)).toMatchObject({timer:100,nonzero:1});
    expect(natural.filter(row => !row.sleeping && row.timer !== 0).map(row => row.timer))
      .toEqual(Array.from({length:10}, (_, i) => i + 100));
    expect(natural.at(-1)).toMatchObject({sleeping:false,timer:0,zero:1,nonzero:null});
  } finally {
    await bds?.stop();
    rmSync(pack, {recursive: true, force: true});
  }
});
