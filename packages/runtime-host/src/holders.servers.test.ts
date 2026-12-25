import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { buildMcstructure, rewriteNativeCommand, toCommandIR } from "@je2be/core";
import { SCRIPT_API_VERSION, loadRewriteContext } from "@je2be/converter";
import { writeStructure } from "../../bridge/src/poc-kit.ts";
import { rewriteResources } from "../../bridge/src/rewrite-resources.ts";

const rewrite = loadRewriteContext(await rewriteResources(), "snbt");
const parse = (source: string) => {
  const parsed = rewrite.parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};
const native = (source: string) => {
  const result = rewriteNativeCommand(source, rewrite);
  if (result.status !== "rewritten" && result.status !== "unchanged") throw Error(JSON.stringify(result));
  return [source, result.command] as const;
};
function writePack(pack: string, data: string, probe: string, gametest: boolean): void {
  mkdirSync(join(pack, "scripts"), {recursive: true});
  cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
  writeFileSync(join(pack, "scripts/data.js"), data);
  writeFileSync(join(pack, "scripts/storage.js"), "export const storage = [];\n");
  writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks = {schemaVersion: 1, packs: []};\n");
  writeFileSync(join(pack, "scripts/probe.js"), probe);
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({
    format_version: 2,
    header: {name: "holder test", description: "holder probe", uuid: "0b6a3a51-87c4-4d71-9d1e-5d63c2b3f1a7", version: [0, 1, 0], min_engine_version: [1, 26, 70]},
    modules: [{type: "script", language: "javascript", uuid: "5e0d0a8e-3f6c-4c39-a2b4-7f3f3c8c51d2", version: [0, 1, 0], entry: "scripts/probe.js"}],
    dependencies: [{module_name: "@minecraft/server-ui", version: "2.0.0"}, {module_name: "@minecraft/server", version: SCRIPT_API_VERSION}, ...gametest ? [{module_name: "@minecraft/server-gametest", version: "1.0.0-beta"}] : []],
  }));
}
/** Core resets entity holders by their runtime holder (the BE entity ID); the probe fills in the ID. */
const resetById = parse("scoreboard players reset 0 held");
const describe = `const resetById = (id, ir = ${JSON.stringify(resetById)}) => ({...ir, source: "scoreboard players reset " + id + " held", command: {...ir.command, nodes: ir.command.nodes.map(node => node.name === "targets" ? {...node, value: {kind: "name", value: id}} : node)}});
const describe = (objective, holder) => objective.hasParticipant(holder) ? objective.getScore(holder) : null;
const entityId = participant => { try { return participant.getEntity()?.id ?? null; } catch { return "unloaded"; } };
const participants = objective => objective.getParticipants().map(p => [p.type, p.type === "FakePlayer" ? p.displayName : entityId(p)]).sort();`;

it("projects player and entity holders so native commands read @s scores three times", async () => {
  const lines = [
    "scoreboard objectives add held dummy",
    "scoreboard players set Delegate held 1",
    "execute as Delegate run scoreboard players set @s held 7",
    "execute as @e[type=minecraft:armor_stand,tag=held] run scoreboard players set @s held 5",
    "scoreboard players set #fake held 3",
    "execute as Delegate run tag @s[scores={held=7}] add seen_player",
    "execute as @e[type=minecraft:armor_stand,tag=held] run tag @s[scores={held=5}] add seen_entity",
  ];
  const nativeCommands = lines.slice(5).map(native);
  const pack = mkdtempSync(join(paths.servers, "holder-test-"));
  try {
    writePack(pack, "export const objectives = []; export const entities = [];\n", `
import { world } from "@minecraft/server";
import { register } from "@minecraft/server-gametest";
import { RuntimeSession } from "./main.js";
${describe}
register("je2be", "score_holders", test => {
  try {
    const player = test.spawnSimulatedPlayer({x: 0, y: 0, z: 0}, "Delegate");
    const stand = test.spawn("minecraft:armor_stand", {x: 0, y: 1, z: 0});
    stand.addTag("held");
    const commands = new Map(${JSON.stringify(nativeCommands)});
    const session = new RuntimeSession(undefined, source => {
      const command = commands.get(source);
      if (command) return {command, completion: "synchronous"};
    });
    session.state.functions.set("test:holders", ${JSON.stringify(lines.map(parse))});
    const result = session.execute(${JSON.stringify(parse("function test:holders"))});
    const objective = world.scoreboard.getObjective("held");
    const projected = {player: describe(objective, player), stand: describe(objective, stand), fake: describe(objective, "#fake"),
      playerParticipant: objective.hasParticipant(player), participants: participants(objective)};
    const tags = {player: player.getTags().sort(), stand: stand.getTags().sort()};
    const nativeChange = session.runNative("overworld", "scoreboard players add @e[type=armor_stand,tag=held] held 10", "synchronous");
    const nativeReset = session.runNative("overworld", "scoreboard players reset Delegate held", "synchronous");
    session.syncScores();
    const synced = Object.fromEntries([...session.state.scores.objectives.get("held")].map(([holder, value]) => [holder === stand.id ? "stand" : holder, value]));
    const reset = session.execute(resetById(stand.id));
    const after = {stand: describe(objective, stand), participants: participants(objective)};
    console.warn("HOLDER_PROBE " + JSON.stringify({ids: {player: player.id, stand: stand.id}, result, projected, tags, nativeChange, nativeReset, synced, reset, after}));
    test.succeed();
  } catch (error) { console.warn("HOLDER_PROBE_ERROR " + error + " " + error.stack); }
}).structureName("je2be:empty");
`, true);
    writeStructure(pack, "empty", buildMcstructure({size: [1, 2, 1], blocks: []}));
    for (let i = 0; i < 3; i++) {
      const bds = await BedrockServer.start({behaviorPacks: [pack]});
      try {
        expect(await bds.exec("gametest run je2be:score_holders")).toMatchObject({ok: true, result: {successCount: 1}});
        const line = await bds.waitForLog(line => line.includes("HOLDER_PROBE ") || line.includes("HOLDER_PROBE_ERROR "), 10_000, "holder probe");
        if (line.includes("HOLDER_PROBE_ERROR ")) throw Error(line);
        const probe = JSON.parse(line.split("HOLDER_PROBE ")[1]!);
        expect(probe).toMatchObject({
          result: {status: "executed", core: {success: false, error: "no result"}, projection: {ok: true}},
          projected: {player: 7, stand: 5, fake: 3, playerParticipant: true,
            participants: [["Entity", probe.ids.stand], ["FakePlayer", "#fake"], ["Player", probe.ids.player]]},
          tags: {player: ["seen_player"], stand: ["held", "seen_entity"]},
          nativeChange: {status: "executed", result: {ok: true, value: {status: "known", successCount: 1}}},
          nativeReset: {status: "executed", result: {ok: true}},
          synced: {"#fake": 3, stand: 15},
          reset: {status: "executed", core: {success: true}, projection: {ok: true}},
          after: {stand: null, participants: [["FakePlayer", "#fake"]]},
        });
      } finally { await bds.stop(); }
    }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});

it("keeps entity holders on the entity across BDS restarts three times", async () => {
  const dir = mkdtempSync(join(paths.servers, "holder-restart-"));
  const pack = join(dir, "pack"), saved = join(dir, "saved");
  const set = parse("execute as @e[type=minecraft:armor_stand,tag=held] run scoreboard players set @s held 7");
  const fake = parse("scoreboard players set #fake held 3");
  const change = parse("execute as @e[type=minecraft:armor_stand,tag=held] run scoreboard players remove @s held 1");
  writePack(pack, 'export const objectives = [["held", []]]; export const entities = [];\n', `
import { world, system } from "@minecraft/server";
import { session } from "./main.js";
${describe}
const run = ir => { const result = session.execute(ir); if (result.status !== "executed" || !result.projection.ok || !(result.core.success || result.core.error === "no result")) throw Error(JSON.stringify(result)); };
world.afterEvents.worldLoad.subscribe(() => {
  const dim = world.getDimension("overworld"), pos = {x: 0.5, y: -59, z: 0.5};
  const early = world.getDynamicProperty("probe:written") ? participants(world.scoreboard.getObjective("held")) : [];
  const poll = system.runInterval(() => {
    try {
      if (!session || !dim.getBlock(pos)) return;
      const objective = world.scoreboard.getObjective("held");
      if (!world.getDynamicProperty("probe:written")) {
        const stand = dim.spawnEntity("minecraft:armor_stand", pos);
        stand.addTag("held");
        run(${JSON.stringify(set)}); run(${JSON.stringify(fake)});
        world.setDynamicProperty("probe:written", stand.id);
        system.clearRun(poll);
        system.runTimeout(() => console.warn("HOLDER_WRITE " + JSON.stringify({stand: describe(objective, stand), participants: participants(objective)})), 5);
        return;
      }
      const stand = dim.getEntities({tags: ["held"]})[0];
      if (!stand) return;
      system.clearRun(poll);
      const id = world.getDynamicProperty("probe:written");
      const restored = {sameId: stand.id === id, runtime: session.state.scores.get(stand.id, "held"), stand: describe(objective, stand), early, participants: participants(objective)};
      run(${JSON.stringify(change)});
      const changed = {runtime: session.state.scores.get(stand.id, "held"), stand: describe(objective, stand)};
      run(resetById(stand.id));
      const removed = {runtime: session.state.scores.get(stand.id, "held") ?? null, stand: describe(objective, stand), participants: participants(objective)};
      console.warn("HOLDER_READ " + JSON.stringify({id, restored, changed, removed}));
    } catch (error) { system.clearRun(poll); console.warn("HOLDER_ERROR " + error + " " + error.stack); }
  }, 1);
});
`, false);
  try {
    for (let i = 0; i < 3; i++) {
      const first = await BedrockServer.start({behaviorPacks: [pack]});
      let written: {participants: unknown[]};
      try {
        const line = await first.waitForLog(l => l.includes("HOLDER_WRITE ") || l.includes("HOLDER_ERROR "), 60_000, "holder write");
        if (line.includes("HOLDER_ERROR ")) throw Error(line);
        written = JSON.parse(line.split("HOLDER_WRITE ")[1]!);
        expect(written).toMatchObject({stand: 7});
      } finally { await first.stop(); }
      cpSync(join(paths.bedrockServer, "worlds", "je2be-test"), saved, {recursive: true});
      const second = await BedrockServer.start({world: saved, behaviorPacks: [pack]});
      try {
        const line = await second.waitForLog(l => l.includes("HOLDER_READ ") || l.includes("HOLDER_ERROR "), 60_000, "holder read");
        if (line.includes("HOLDER_ERROR ")) throw Error(line);
        const read = JSON.parse(line.split("HOLDER_READ ")[1]!);
        expect(read).toMatchObject({
          restored: {sameId: true, runtime: 7, stand: 7, participants: written.participants},
          changed: {runtime: 6, stand: 6},
          removed: {runtime: null, stand: null, participants: [["FakePlayer", "#fake"]]},
        });
        // Before the entity's chunk loads, startup projection must not create a fake player named by its ID.
        expect(read.restored.early).not.toContainEqual(["FakePlayer", read.id]);
      } finally { await second.stop(); }
      rmSync(saved, {recursive: true, force: true});
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

it("keeps an offline player's runtime score and projects it back on rejoin three times", async () => {
  const pack = mkdtempSync(join(paths.servers, "holder-offline-"));
  const ir = (source: string) => JSON.stringify(parse(source));
  try {
    writePack(pack, "export const objectives = []; export const entities = [];\n", `
import { world, system, GameMode } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { RuntimeSession } from "./main.js";
${describe}
const t = f => { try { return f(); } catch (error) { return "throws: " + error.message; } };
const identity = (objective, p) => ({type: p.type, displayName: p.displayName, id: p.id, isValid: p.isValid,
  entity: t(() => p.getEntity()?.id ?? null), score: t(() => objective.getScore(p))});
const wait = ticks => new Promise(resolve => system.runTimeout(resolve, ticks));
const run = (session, ir) => { const result = session.execute(ir); if (result.status !== "executed" || !result.projection.ok || !(result.core.success || result.core.error === "no result")) throw Error(JSON.stringify(result)); };
world.afterEvents.worldLoad.subscribe(async () => {
  try {
    const location = {dimension: world.getDimension("overworld"), x: 0.5, y: -59, z: 0.5};
    const first = spawnSimulatedPlayer(location, "Leaver", GameMode.Survival);
    await wait(5);
    const session = new RuntimeSession();
    run(session, ${ir("scoreboard objectives add held dummy")});
    run(session, ${ir("scoreboard players set Leaver held 7")});
    const objective = world.scoreboard.getObjective("held");
    const own = first.scoreboardIdentity;
    const online = {player: describe(objective, first), identity: identity(objective, own), participants: participants(objective)};
    first.disconnect();
    await wait(10);
    const raw = {identity: identity(objective, own), byName: t(() => objective.getScore("Leaver")), hasName: objective.hasParticipant("Leaver"), entity: t(() => world.getEntity(first.id)?.id ?? null)};
    session.syncScores();
    const left = {runtime: session.state.scores.get("Leaver", "held") ?? null, fake: describe(objective, "Leaver"), participants: participants(objective)};
    run(session, ${ir("scoreboard players add Leaver held 2")});
    const nativeAdd = session.runNative("overworld", "scoreboard players add Leaver held 1", "synchronous");
    session.syncScores();
    const offline = {runtime: session.state.scores.get("Leaver", "held") ?? null, fake: describe(objective, "Leaver"), own: t(() => objective.getScore(own)), nativeAdd};
    const second = spawnSimulatedPlayer(location, "Leaver", GameMode.Survival);
    await wait(10);
    const rawRejoin = {sameEntity: second.id === first.id, identity: second.scoreboardIdentity?.id ?? null, sameIdentity: second.scoreboardIdentity?.id === own.id};
    session.syncScores();
    const rejoined = {runtime: session.state.scores.get("Leaver", "held") ?? null, player: describe(objective, second), fake: objective.hasParticipant("Leaver"), participants: participants(objective)};
    console.warn("OFFLINE_PROBE " + JSON.stringify({online, raw, left, offline, rawRejoin, rejoined}));
  } catch (error) { console.warn("OFFLINE_PROBE_ERROR " + error + " " + error.stack); }
});
`, true);
    for (let i = 0; i < 3; i++) {
      const bds = await BedrockServer.start({behaviorPacks: [pack]});
      try {
        const line = await bds.waitForLog(line => line.includes("OFFLINE_PROBE ") || line.includes("OFFLINE_PROBE_ERROR "), 60_000, "offline probe");
        if (line.includes("OFFLINE_PROBE_ERROR ")) throw Error(line);
        const probe = JSON.parse(line.split("OFFLINE_PROBE ")[1]!);
        expect(probe).toMatchObject({
          online: {player: 7, identity: {type: "Player", displayName: "Leaver", isValid: true, score: 7}},
          // BE keeps the offline player's identity, but not its name or entity.
          raw: {identity: {type: "Player", displayName: "commands.scoreboard.players.offlinePlayerName", id: probe.online.identity.id, isValid: true, score: 7},
            hasName: false, entity: null},
          left: {runtime: 7, fake: 7},
          offline: {runtime: 10, fake: 10, own: 7, nativeAdd: {status: "executed", result: {ok: true, value: {status: "known", successCount: 1}}}},
          // A simulated player that spawns again is a new entity without a scoreboard identity.
          rawRejoin: {sameEntity: false, identity: null, sameIdentity: false},
          rejoined: {runtime: 10, player: 10, fake: false},
        });
        expect(probe.raw.identity.entity).toMatch(/^throws: /);
        expect(probe.raw.byName).toMatch(/^throws: /);
      } finally { await bds.stop(); }
    }
  } finally { rmSync(pack, {recursive: true, force: true}); }
});

it("matches Java player death, leave, stick use and mining criteria in the runtime and Bedrock scoreboard", async () => {
  const name = "CriteriaBot";
  const sticks = ["carrot_on_a_stick", "warped_fungus_on_a_stick"];
  const blocks = ["oak_log", "iron_ore", "wheat", "red_mushroom", "brown_mushroom"];
  const definitions = [["death", "deathCount"], ["deaths", "custom:deaths"], ["left", "custom:leave_game"],
    ...sticks.map((item, index) => [`stick${index}`, `minecraft.used:minecraft.${item}`]),
    ...blocks.map((block, index) => [`mined${index}`, `mined:${block}`]),
    ["iron_uses", "minecraft.used:minecraft.iron_pickaxe"], ["stone_uses", "used:stone_pickaxe"]];
  const tickCriteria = [["played", "minecraft.custom:play_time"], ["sneaked", "minecraft.custom:minecraft.sneak_time"]];
  const adds = [...definitions, ...tickCriteria].map(([id, criterion]) => `scoreboard objectives add ${id} ${criterion}`);
  const java = await JavaServer.startCarpet();
  let reference: (number | undefined)[];
  let initial: [string, [], string][];
  try {
    for (const line of adds) expect(await java.exec(line)).toContain("Created new objective");
    const initialDeath = (await java.dump({scores: true})).scores!.find(objective => objective.objective === "death");
    expect(initialDeath).toEqual({objective: "death", criterion: "deathCount", scores: []});
    initial = [[initialDeath!.objective, [], initialDeath!.criterion!]];
    await java.exec("fill 6 -60 6 11 -60 12 minecraft:stone");
    await java.spawnFakePlayer(name, [8.5, -59, 8.5]);
    await java.exec(`gamemode survival ${name}`);
    for (const [index, item] of sticks.entries()) {
      expect(await java.exec(`item replace entity ${name} weapon.mainhand with minecraft:${item}`)).toContain("Replaced");
      await java.rightClickFakePlayer(name, [8.5, -57, 12.5]);
      await expect.poll(() => java.exec(`scoreboard players list ${name}`)).toContain(`[stick${index}]: 1`);
    }
    await java.exec(`item replace entity ${name} weapon.mainhand with minecraft:iron_pickaxe`);
    for (const [index, block] of blocks.entries()) {
      if (block === "brown_mushroom") await java.exec(`item replace entity ${name} weapon.mainhand with minecraft:stone_pickaxe`);
      const target = block === "wheat" ? "8 -59 11" : "8 -58 11";
      if (block === "wheat") await java.exec("setblock 8 -60 11 minecraft:farmland");
      if (block.endsWith("_mushroom")) await java.exec("setblock 8 -59 11 minecraft:mycelium");
      expect(await java.exec(`setblock ${target} minecraft:${block}`)).toContain("Changed the block");
      const [x, y, z] = target.split(" ").map(Number);
      const hitHeight = block === "wheat" || block.endsWith("_mushroom") ? 0.08 : 0.5;
      await java.exec(`player ${name} look at ${x! + 0.5} ${y! + hitHeight} ${z! + 0.5}`);
      await java.exec(`player ${name} attack continuous`);
      await expect.poll(() => java.exec(`scoreboard players list ${name}`), {timeout: 7000}).toContain(`[mined${index}]: 1`);
      await java.exec(`player ${name} stop`);
    }
    const tickScores = async () => {
      const result = await java.exec(`scoreboard players list ${name}`);
      return tickCriteria.map(([id]) => Number(new RegExp(`\\[${id}\\]: (\\d+)`).exec(result)?.[1] ?? 0));
    };
    expect((await tickScores())[1]).toBe(0);
    await java.exec(`player ${name} sneak`);
    await expect.poll(async () => (await tickScores())[1]).toBeGreaterThan(0);
    const [beforePlay, beforeSneak] = await tickScores();
    await expect.poll(async () => (await tickScores())[1]! - beforeSneak!).toBeGreaterThanOrEqual(10);
    const [afterPlay, afterSneak] = await tickScores();
    const playDelta = afterPlay! - beforePlay!;
    expect(afterSneak! - beforeSneak!).toBe(playDelta);
    await expect.poll(() => java.exec(`damage ${name} 1000 minecraft:generic_kill`), {timeout: 7000}).toContain("Applied");
    await expect.poll(() => java.exec(`scoreboard players list ${name}`), {timeout: 5000}).toContain("[deaths]: 1");
    // Carpet may already have removed the dead player. Ensure one disconnect either way.
    if ((await java.exec("list")).endsWith(name)) await java.exec(`player ${name} kill`);
    await expect.poll(() => java.exec(`scoreboard players list ${name}`), {timeout: 5000}).toContain("[left]: 1");
    const saved = (await java.dump({scores: true})).scores!;
    reference = definitions.map(([id]) => saved.find(objective => objective.objective === id)?.scores.find(score => score.participant === name)?.score);
    expect(reference).toEqual(definitions.map(([id]) => id === "iron_uses" ? 4 : 1));
  } finally { await java.stop(); }

  const pack = mkdtempSync(join(paths.servers, "holder-criteria-"));
  try {
    writePack(pack, `export const objectives = ${JSON.stringify(initial)}; export const entities = [];\nexport const minedBlocks = ${JSON.stringify(blocks.map(block => [`minecraft:${block}`, [[`minecraft:${block}`]]]))};\n`, `
import { world, system, GameMode, ItemStack } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session, restoreState } from "./main.js";
world.afterEvents.worldLoad.subscribe(async () => {
  try {
    while (!session) await system.waitTicks(1);
    for (const ir of ${JSON.stringify(adds.slice(1).map(parse))}) {
      const result = session.execute(ir);
      if (result.status !== "executed" || !result.projection.ok || !(result.core.success || result.core.error === "no result")) throw Error(JSON.stringify(result));
    }
    const name = ${JSON.stringify(name)}, ids = ${JSON.stringify(definitions.map(([id]) => id))};
    const tickIds = ${JSON.stringify(tickCriteria.map(([id]) => id))};
    const initial = [...ids, ...tickIds].map(id => session.state.scores.get(name, id));
    const tickScores = () => tickIds.map(id => session.state.scores.get(name, id) ?? 0);
    const dimension = world.getDimension("overworld");
    const player = spawnSimulatedPlayer({dimension, x: 8.5, y: -59, z: 8.5}, name, GameMode.Survival);
    await system.waitTicks(5);
    const inventory = player.getComponent("inventory").container;
    for (const [index, item] of ${JSON.stringify(sticks)}.entries()) {
      inventory.setItem(0, new ItemStack(item));
      // Right after the first stick, BDS refused the second for some ticks.
      let used = false;
      for (let ticks = 0; ticks < 60 && !(used = player.useItemInSlot(0)); ticks++) await system.waitTicks(1);
      if (!used) throw Error("could not use " + item);
      for (let ticks = 0; ticks < 60 && session.state.scores.get(name, "stick" + index) === undefined; ticks++) await system.waitTicks(1);
      if (session.state.scores.get(name, "stick" + index) !== 1) throw Error("use did not count: " + item);
    }
    inventory.setItem(0, new ItemStack("iron_pickaxe"));
    for (const [index, block] of ${JSON.stringify(blocks)}.entries()) {
      if (block === "brown_mushroom") inventory.setItem(0, new ItemStack("stone_pickaxe"));
      const location = {x: 8, y: -59, z: 10};
      const soil = block === "wheat" ? "farmland" : block.endsWith("_mushroom") ? "mycelium" : "stone";
      dimension.getBlock({...location, y: -60}).setType(soil);
      dimension.getBlock(location).setType(block);
      if (!player.breakBlock(location)) throw Error("could not start breaking " + block);
      for (let ticks = 0; ticks < 120 && session.state.scores.get(name, "mined" + index) === undefined; ticks++) {
        await system.waitTicks(1);
      }
      if (session.state.scores.get(name, "mined" + index) !== 1) throw Error("mining did not count: " + block);
      player.stopBreakingBlock();
    }
    const before = tickScores();
    if (before[0] <= 0 || before[1] !== 0) throw Error("idle scores: " + JSON.stringify(before));
    player.isSneaking = true;
    await system.waitTicks(2);
    const start = tickScores();
    await system.waitTicks(10);
    const active = tickScores().map((score, index) => score - start[index]);
    player.kill();
    await system.waitTicks(10);
    player.disconnect();
    await system.waitTicks(10);
    const saved = restoreState({get: key => world.getDynamicProperty(key)});
    console.warn("CRITERIA_PROBE " + JSON.stringify({
      initial, active,
      core: ids.map(id => session.state.scores.get(name, id)),
      projected: ids.map(id => world.scoreboard.getObjective(id).getScore(name)),
      persisted: ids.map(id => saved.scores.get(name, id)),
      criteria: ids.map(id => saved.scores.eventCriteria.get(id)),
    }));
  } catch (error) { console.warn("CRITERIA_ERROR " + error + " " + error.stack); }
});
`, true);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      const line = await bds.waitForLog(message => /CRITERIA_(PROBE|ERROR) /.test(message), 30_000, "score criteria");
      if (line.includes("CRITERIA_ERROR ")) throw Error(line);
      expect(JSON.parse(line.split("CRITERIA_PROBE ")[1]!)).toEqual({
        initial: [...definitions, ...tickCriteria].map(() => null), active: [10, 10], core: reference, projected: reference, persisted: reference,
        criteria: ["deathCount", "minecraft.custom:minecraft.deaths", "minecraft.custom:minecraft.leave_game",
          ...sticks.map(item => `minecraft.used:minecraft.${item}`), ...blocks.map(block => `minecraft.mined:minecraft.${block}`),
          "minecraft.used:minecraft.iron_pickaxe", "minecraft.used:minecraft.stone_pickaxe"],
      });
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 120_000);
