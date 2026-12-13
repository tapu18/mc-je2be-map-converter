import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { buildMcstructure, CommandParser, normalizeCommandIR, rewriteNativeCommand, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { SCRIPT_API_VERSION, loadRewriteContext } from "@je2be/converter";
import { writeStructure } from "../../bridge/src/poc-kit.ts";
import { rewriteResources } from "../../bridge/src/rewrite-resources.ts";

it("projects core scores and exercises the Script API host on BDS three times", async () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, { textFormat: "snbt" });
  const lines = ["scoreboard objectives add test dummy", "scoreboard players set alice test 42", "scoreboard players reset alice test", "scoreboard objectives remove test",
    "data modify entity @e[tag=pose_probe,limit=1] Rotation set value [45.5f,-30.25f]",
    "data modify entity @e[tag=pose_probe,limit=1] Motion set value [0.125d,-0.25d,0.125d]",
    "execute store result block 2 100 0 Items[0].Count int 2 run return 2",
    "execute store success block 2 100 0 Items[0].Count int 1 run return fail"];
  const commands = lines.map(line => { const parsed = parser.parse(line); if (!parsed.ok) throw Error(parsed.error.message); 
    const ir = toCommandIR(line, parsed.nodes);
    if (!line.includes("Count")) return ir;
    // `Count` is the stack size of Java 1.20.4 (#380).
    const normalized = normalizeCommandIR(ir, "1.20.4");
    if (!normalized.ok) throw Error(normalized.reason);
    return normalized.ir;
  });
  const fieldLines = [
    `data merge entity @e[tag=pose_probe,limit=1] {CustomName:'{"extra":[{"text":"!"}],"color":"red","text":"Beta"}'}`,
    "data modify storage test:entity name set from entity @e[tag=pose_probe,limit=1] CustomName",
    "data remove entity @e[tag=pose_probe,limit=1] CustomName",
    "data merge entity @e[tag=pose_probe,limit=1] {Invisible:1b,Fire:7s}",
    "data remove entity @e[tag=pose_probe,limit=1] Invisible",
  ];
  const fieldCommands = fieldLines.map((line, index) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw Error(parsed.error.message);
    return serializeCommandIR({
      grammarVersion: index < 3 ? "1.21.4" : "26.3", textFormat: index < 3 ? "json" : "snbt", ir: toCommandIR(line, parsed.nodes),
    });
  });
  const pack = mkdtempSync(join(paths.servers, "host-test-"));
  try {
    mkdirSync(join(pack, "scripts"));
    cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
    writeFileSync(join(pack, "scripts/data.js"), "export const objectives = []; export const entities = [];\n");
  writeFileSync(join(pack, "scripts/storage.js"), "export const storage = [];\n");
  writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks = {schemaVersion: 1, packs: []};\n");
    writeFileSync(join(pack, "scripts/probe.js"), `
import { ItemStack, system, world } from "@minecraft/server";
import { RuntimeSession, candidates, entity, readBlock, writeBlock, nativeCommand, readProperty, writeProperty, deserializeCommandIR } from "./main.js";
world.afterEvents.worldLoad.subscribe(async () => {
 try {
  const dim = world.getDimension("overworld"), pos = {x: 0, y: 100, z: 0};
  await world.tickingAreaManager.createTickingArea("host_test", {dimension: dim, from: pos, to: pos});
  const session = new RuntimeSession(), commands = ${JSON.stringify(commands)};
  const add = session.execute(commands[0]), set = session.execute(commands[1]);
  const score = world.scoreboard.getObjective("test").getScore("alice");
  const reset = session.execute(commands[2]), remaining = world.scoreboard.getObjective("test").getParticipants().map(p => p.displayName);
  const remove = session.execute(commands[3]);
  const failure = new RuntimeSession(); world.scoreboard.addObjective("test", "test");
  const conflict = failure.execute(commands[0]), stopped = failure.execute(commands[1]);
  world.scoreboard.removeObjective("test");
  const write = writeBlock("overworld", pos, {type: "minecraft:stone", states: {}}), block = readBlock("overworld", pos);
  const outside = readBlock("overworld", {x: 0, y: 9999, z: 0});
  const spawned = dim.spawnEntity("minecraft:armor_stand", {x:0.5,y:110,z:0.5});
  spawned.addTag("pose_probe");
  const rotate = session.execute(commands[4]), move = session.execute(commands[5]);
  const before = spawned.location;
  await system.waitTicks(1);
  const after = spawned.location, velocity = spawned.getVelocity();
  await system.waitTicks(2);
  const nativeRotation = spawned.getRotation();
  const chest = dim.getBlock({x:2,y:100,z:0});
  chest.setType("minecraft:chest");
  const inventory = chest.getComponent("minecraft:inventory").container;
  inventory.setItem(5, new ItemStack("minecraft:stone", 6));
  inventory.setItem(9, new ItemStack("minecraft:apple", 7));
  const legacyStore = session.execute(commands[6]), legacyCount = inventory.getItem(5)?.amount;
  session.execute(commands[7]);
  const legacyEmpty = !inventory.getItem(5), untouchedCount = inventory.getItem(9)?.amount;
  const [legacyWrite, legacyCopy, legacyRemove, light, show] = ${JSON.stringify(fieldCommands)}.map(line => {
    const decoded = deserializeCommandIR(line);
    if (!decoded.ok) throw Error(decoded.diagnostic);
    return decoded.document.ir;
  });
  const nameWrite = session.execute(legacyWrite).core, display = spawned.nameTag;
  const nameCopy = session.execute(legacyCopy).core, nameNbt = session.state.storage.get("test:entity").value.get("name")?.value;
  const nameRemove = session.execute(legacyRemove).core, clearedName = spawned.nameTag;
  const applyFields = session.execute(light).core, invisibleEffect = !!spawned.getEffect("minecraft:invisibility");
  const physicalFire = spawned.getComponent("minecraft:onfire")?.onFireTicksRemaining;
  const removeInvisible = session.execute(show).core, clearedEffect = !spawned.getEffect("minecraft:invisibility");
  await system.waitTicks(10);
  const expiredFire = spawned.getComponent("minecraft:onfire")?.onFireTicksRemaining ?? 0;
  const list = candidates("overworld"), found = entity(spawned.id);
  const removedId = spawned.id; spawned.remove();
  const missing = entity(removedId);
  const native = nativeCommand("overworld", "testforblock 0 100 0 stone", "synchronous");
  const nativeSession = new RuntimeSession();
  const unknown = nativeSession.runNative("overworld", "testforblock 0 100 0 stone", "deferred"), unknownStopped = nativeSession.execute(commands[0]);
  const unloaded = readBlock("overworld", {x: 100000, y: 100, z: 100000});
  const badBlock = writeBlock("overworld", pos, {type: "invalid:block", states: {}});
  const badNative = nativeCommand("overworld", "invalid_command", "synchronous");
  const propertyWrite = writeProperty("host:test", 42), property = readProperty("host:test");
  console.warn("HOST_PROBE " + JSON.stringify({add,set,score,reset,remaining,remove,conflict,stopped,write,block,outside,list,found,missing,native,unknown,unknownStopped,unloaded,badBlock,badNative,propertyWrite,property,rotate,move,before,after,velocity,nativeRotation,legacyStore,legacyCount,legacyEmpty,untouchedCount,nameWrite,display,nameCopy,nameNbt,nameRemove,clearedName,applyFields,invisibleEffect,physicalFire,removeInvisible,clearedEffect,expiredFire}));
 } catch (error) { console.warn("HOST_PROBE_ERROR " + String(error) + " " + error.stack); }
});
`);
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({ format_version: 2, header: { name: "host test", description: "host probe", uuid: "e5693acb-1af8-49b3-8a8a-126525bca607", version: [0, 1, 0], min_engine_version: [1, 26, 60] }, modules: [{ type: "script", language: "javascript", uuid: "6f6b1259-bf61-4f01-93b2-27ff5b28ad98", version: [0, 1, 0], entry: "scripts/probe.js" }], dependencies: [{module_name: "@minecraft/server-ui", version: "2.0.0"}, { module_name: "@minecraft/server", version: SCRIPT_API_VERSION }] }));
    for (let i = 0; i < 3; i++) {
      const bds = await BedrockServer.start({ behaviorPacks: [pack], tickingArea: false });
      try {
        const line = await bds.waitForLog(line => line.includes("HOST_PROBE ") || line.includes("HOST_PROBE_ERROR "), 60_000, "host probe");
        if (line.includes("HOST_PROBE_ERROR ")) throw Error(line);
        const result = JSON.parse(line.slice(line.indexOf("HOST_PROBE ") + "HOST_PROBE ".length));
        expect(result).toMatchObject({ add: {core: {success: true}, projection: {ok: true}}, set: {core: {success: true, result: 42}, projection: {ok: true}}, score: 42, reset: {projection: {ok: true}}, remaining: [], remove: {projection: {ok: true}}, conflict: {projection: {ok: false}}, stopped: {status: "inconsistent"}, write: {ok: true}, block: {ok: true, value: {type: "minecraft:stone"}}, outside: {ok: false, error: {kind: "out-of-bounds"}}, list: {ok: true, value: {complete: false}}, found: {ok: true, value: {type: "minecraft:armor_stand"}}, missing: {ok: false, error: {kind: "absent"}}, native: {ok: true, value: {status: "known", successCount: 1}}, unknown: {result: {ok: true, value: {status: "unknown"}}}, unknownStopped: {status: "unknown-native"}, unloaded: {ok: false, error: {kind: "unloaded"}}, badBlock: {ok: false}, badNative: {ok: false}, propertyWrite: {ok: true}, property: {ok: true, value: 42} });
        expect(result.list.value.ids).toContain(result.found.value.id);
        expect(result.rotate.core).toMatchObject({success: true});
        expect(result.move.core).toMatchObject({success: true});
        expect(result.nativeRotation).toEqual({x: -30.25, y: 45.5});
        expect(result.velocity.x).toBeCloseTo(0.125, 3);
        expect(result.velocity.y).toBeCloseTo(-0.25, 3);
        expect(result.velocity.z).toBeCloseTo(0.125, 3);
        expect(result.after.y - result.before.y).toBeCloseTo(-0.25, 3);
        expect(result.legacyStore.core).toEqual({success: true, result: 2});
        expect(result.legacyCount).toBe(4);
        expect(result.legacyEmpty).toBe(true);
        expect(result.untouchedCount).toBe(7);
        expect(result).toMatchObject({
          nameWrite: {success: true}, display: "§cBeta!", nameCopy: {success: true},
          // Java 1.21.4 data get after writing the same component.
          nameNbt: '{"text":"Beta","extra":["!"],"color":"red"}', nameRemove: {success: true}, clearedName: "",
          applyFields: {success: true}, invisibleEffect: true, physicalFire: 20,
          removeInvisible: {success: true}, clearedEffect: true,
        });
        expect(result.expiredFire).toBeLessThanOrEqual(0);
      } finally { await bds.stop(); }
    }
  } finally { rmSync(pack, { recursive: true, force: true }); }
});

it("delegates a function's setblock and score-bearing tellraw to BDS three times", async () => {
  const rewrite = loadRewriteContext(await rewriteResources(), "snbt");
  const lines = [
    "scoreboard objectives add delegated dummy",
    "scoreboard players set alice delegated 41",
    "execute as Delegate at @s positioned ~2 ~ ~ run setblock ~ ~2 ~ minecraft:stone",
    "scoreboard players add alice delegated 1",
    'return run execute as Delegate at @s run tellraw @s {score:{name:"alice",objective:"delegated"}}',
  ];
  const parse = (source: string) => {
    const parsed = rewrite.parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
  };
  const nativeCommands = [lines[2]!, lines[4]!].map(source => {
    const result = rewriteNativeCommand(source, rewrite);
    if (result.status !== "rewritten" && result.status !== "unchanged") throw Error(JSON.stringify(result));
    return [source, result.command];
  });
  const tag = "execute positioned -0.0000001 -59 0 rotated -0.0000001 0 run tag Delegate add prepared_native";
  const tagRewrite = rewriteNativeCommand(tag, rewrite);
  if (tagRewrite.status !== "unchanged" && tagRewrite.status !== "rewritten") throw Error(JSON.stringify(tagRewrite));
  const pack = mkdtempSync(join(paths.servers, "native-test-"));
  try {
    mkdirSync(join(pack, "scripts"));
    cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
    writeFileSync(join(pack, "scripts/data.js"), `export const objectives = []; export const entities = [];
export const nativeCommands = ${JSON.stringify([[tag, tagRewrite.command]])};\n`);
    writeFileSync(join(pack, "scripts/storage.js"), "export const storage = [];\n");
    writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks = {schemaVersion: 1, packs: []};\n");
    writeStructure(pack, "empty", buildMcstructure({size: [1, 2, 1], blocks: []}));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { world } from "@minecraft/server";
import { register } from "@minecraft/server-gametest";
import { RuntimeSession, deserializeCommandIR, session as preparedSession } from "./main.js";
const decode = line => { const read = deserializeCommandIR(line); if (!read.ok) throw Error(read.diagnostic); return read.document.ir; };
register("je2be", "native_delegate", test => {
  try {
    const player = test.spawnSimulatedPlayer({x: 0, y: 0, z: 0}, "Delegate");
    const prepared = preparedSession.execute(decode(${JSON.stringify(parse(tag))}));
    const {x, y, z} = player.location;
    const commands = new Map(${JSON.stringify(nativeCommands)}), observed = [];
    const session = new RuntimeSession(undefined, source => {
      const command = commands.get(source);
      if (!command) return;
      observed.push(world.scoreboard.getObjective("delegated")?.getScore("alice"));
      return {command, completion: "synchronous"};
    });
    session.state.functions.set("test:delegate", ${JSON.stringify(lines.map(parse))}.map(decode));
    const result = session.execute(decode(${JSON.stringify(parse("function test:delegate"))}));
    const dimension = session.execute(decode(${JSON.stringify(parse("data modify storage test:nbt dimension set from entity @a[name=Delegate,limit=1] Dimension"))}));
    const javaDimension = session.state.storage.get("test:nbt").value.get("dimension")?.value;
    const block = player.dimension.getBlock({x: Math.floor(x) + 2, y: Math.floor(y) + 2, z: Math.floor(z)});
    const deferred = new RuntimeSession(undefined, () => ({command: "tag Delegate add deferred_native", completion: "deferred"}));
    const unknown = deferred.execute(decode(${JSON.stringify(parse("tag Delegate add deferred_native"))}));
    const stopped = deferred.execute(decode(${JSON.stringify(parse(tag))}));
    console.warn("NATIVE_PROBE " + JSON.stringify({result, observed, block: block?.typeId, prepared, tagged: player.hasTag("prepared_native"), unknown, stopped, dimension, javaDimension}));
    test.succeed();
  } catch (error) { console.warn("NATIVE_PROBE_ERROR " + error + " " + error.stack); }
}).structureName("je2be:empty");
`);
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({
      format_version: 2,
      header: {name: "native test", description: "native probe", uuid: "abe092b0-3457-4e73-b041-9024e6eee86b", version: [0, 1, 0], min_engine_version: [1, 26, 60]},
      modules: [{type: "script", language: "javascript", uuid: "ca21baf0-a8ad-4932-9210-3a9226b2f44d", version: [0, 1, 0], entry: "scripts/probe.js"}],
      dependencies: [{module_name: "@minecraft/server-ui", version: "2.0.0"}, {module_name: "@minecraft/server", version: SCRIPT_API_VERSION}, {module_name: "@minecraft/server-gametest", version: "1.0.0-beta"}],
    }));
    for (let i = 0; i < 3; i++) {
      const bds = await BedrockServer.start({behaviorPacks: [pack]});
      try {
        expect(await bds.exec("gametest run je2be:native_delegate")).toMatchObject({ok: true, result: {successCount: 1}});
        const line = await bds.waitForLog(line => line.includes("NATIVE_PROBE ") || line.includes("NATIVE_PROBE_ERROR "), 10_000, "native probe");
        if (line.includes("NATIVE_PROBE_ERROR ")) throw Error(line);
        expect(JSON.parse(line.split("NATIVE_PROBE ")[1]!)).toEqual({
          result: {status: "executed", core: {success: true, result: 1}, projection: {ok: true}},
          // The resolver reads BE when each line is delegated. A block write cannot read scores, so they are projected
          // only before the tellraw (#648).
          observed: [null, 42],
          block: "minecraft:stone",
          prepared: {status: "executed", core: {success: true, result: 1}, projection: {ok: true}},
          tagged: true,
          dimension: {status: "executed", core: {success: true, result: 1}, projection: {ok: true}},
          javaDimension: "minecraft:overworld",
          unknown: {status: "executed", core: {status: "unknown"}, projection: {ok: true}},
          stopped: {status: "unknown-native"},
        });
      } finally { await bds.stop(); }
    }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});
