import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { CommandParser, toCommandIR } from "@je2be/core";
import { expect, it } from "vitest";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";

it("sees same-tick entity changes and preserves the loaded selector scope in BDS", async () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), {textFormat: "snbt"});
  const commands = Object.fromEntries(Object.entries({
    tagged: "execute if entity @s[tag=selected]",
    candidates: "execute if entity @e[tag=selected]",
    untagged: "execute if entity @s[tag=!selected]",
    local: "execute if entity @s[distance=..1,dx=0,dy=0,dz=0]",
    atNether: "execute at @s if dimension minecraft:the_nether",
    self: "execute if entity @s",
    spawn: 'summon minecraft:armor_stand 9.5 100 9.5 {Tags:["selected"]}',
    move: "data modify entity @s Pos set value [10.5d,100d,10.5d]",
  }).map(([key, source]) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return [key, toCommandIR(source, parsed.nodes)];
  }));
  const root = mkdtempSync(join(tmpdir(), "je2be-executor-selector-"));
  try {
    writeInitPack(root, []);
    const pack = join(root, "behavior_packs", "je2be_init");
    const main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    const wire = JSON.stringify(commands, (_key, value) => value instanceof Map ? {entries: [...value]} : value);
    writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
const commands = JSON.parse(${JSON.stringify(wire)}, (_key, value) =>
  Array.isArray(value?.entries) ? new Map(value.entries) : value);
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "je2be:executor_selector") return;
  try {
    const overworld = world.getDimension("overworld");
    const nether = world.getDimension("nether");
    const runtime = new RuntimeSession();
    const tick = system.currentTick;
    const host = runtime.state.host;
    const reports = {};
    let executor;
    const run = (name, position = [5.5, 100, 5.5]) => {
      const result = runtime.execute(commands[name], { executor, position, dimension: "minecraft:overworld",
        rotation: [0, 0], anchor: "feet" });
      if (result.status !== "executed" || !("success" in result.core)) throw Error(JSON.stringify(result));
      return result.core.success ? result.core.result : 0;
    };
    const matchesEnumeration = () => {
      const direct = host.entityById(executor);
      const enumerated = host.entities().find(entity => entity.id === executor);
      if (JSON.stringify(direct) !== JSON.stringify(enumerated)) {
        throw Error("direct: " + JSON.stringify(direct) + " enumerated: " + JSON.stringify(enumerated));
      }
      return direct !== undefined;
    };

    reports.noExecutor = run("self");
    overworld.runCommand("summon armor_stand 5.5 100 5.5");
    const native = overworld.getEntities({type:"minecraft:armor_stand"})[0];
    executor = native.id;
    reports.created = [matchesEnumeration(), run("untagged"), run("local")];
    native.runCommand("tag @s add selected");
    reports.tagged = [matchesEnumeration(), run("tagged"), run("untagged"), run("candidates")];
    native.runCommand("tp @s 7.5 100 7.5");
    reports.moved = [matchesEnumeration(), run("local"), run("local", [7.5, 100, 7.5])];
    native.runCommand("tag @s remove selected");
    reports.untagged = [matchesEnumeration(), run("tagged"), run("untagged"), run("candidates")];
    overworld.runCommand("kill @e[type=armor_stand]");
    reports.killed = [matchesEnumeration(), run("self")];

    const otherDimension = nether.spawnEntity("minecraft:armor_stand", {x:5.5,y:100,z:5.5});
    executor = otherDimension.id;
    reports.dimension = [matchesEnumeration(), run("atNether"), run("local")];
    otherDimension.remove();

    reports.spawned = run("spawn");
    const summoned = overworld.getEntities({tags:["selected"]})[0];
    executor = summoned.id;
    reports.runtimeMove = [matchesEnumeration(), run("tagged"), run("candidates"),
      run("move"), run("local", [10.5, 100, 10.5])];
    summoned.remove();
    reports.removed = [matchesEnumeration(), run("self"), run("candidates")];
    if (system.currentTick !== tick) throw Error("mutation checks crossed a tick boundary");

    const location = {x:512.5, y:100, z:512.5};
    executor = overworld.spawnEntity("minecraft:armor_stand", location).id;
    reports.loaded = [matchesEnumeration(), run("self")];
    overworld.runCommand("tickingarea remove executor_remote");
    let retries = 0;
    const interval = system.runInterval(() => {
      try {
        const chunkLoaded = overworld.isChunkLoaded(location);
        const present = matchesEnumeration();
        if ((chunkLoaded || present) && ++retries < 100) return;
        system.clearRun(interval);
        reports.unloaded = [chunkLoaded, present, run("self")];
        console.warn("EXECUTOR_SELECTOR " + JSON.stringify(reports));
      } catch (error) {
        system.clearRun(interval);
        console.warn("EXECUTOR_SELECTOR " + JSON.stringify({error: String(error), stack: error.stack}));
      }
    }, 1);
  } catch (error) {
    console.warn("EXECUTOR_SELECTOR " + JSON.stringify({error: String(error), stack: error.stack}));
  }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("gamerule doMobSpawning false");
      for (const [name, dimension, x, z] of [
        ["executor_overworld", "overworld", 0, 0],
        ["executor_remote", "overworld", 512, 512],
        ["executor_nether", "nether", 0, 0],
      ] as const) {
        const command = `tickingarea add ${x} 100 ${z} ${x + 15} 100 ${z + 15} ${name}`;
        expect((await bds.exec(command, dimension)).result?.successCount, command).toBe(1);
        await expect.poll(async () => (await bds.request<boolean>("loaded", {pos: [x + 5, 100, z + 5], dimension})).result,
          {timeout: 30_000}).toBe(true);
      }
      bds.console("scriptevent je2be:executor_selector");
      await waitForLog(bds.log, line => line.includes("EXECUTOR_SELECTOR ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [result] = jsonLines(bds.log, "EXECUTOR_SELECTOR");
      expect(result).toEqual({
        noExecutor: 0, created: [true, 1, 1], tagged: [true, 1, 0, 1], moved: [true, 0, 1],
        dimension: [true, 1, 1], untagged: [true, 0, 1, 0], killed: [false, 0],
        spawned: 1, runtimeMove: [true, 1, 1, 1, 1], removed: [false, 0, 0],
        loaded: [true, 1], unloaded: [false, false, 0],
      });
    } finally { await bds.stop(); }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
