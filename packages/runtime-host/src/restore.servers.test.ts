import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { buildMcstructure, commandBlock, CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode, type PlacedEntity } from "@je2be/core";
import { writeInitPack } from "@je2be/converter";

const area = "je2be_entity_init";
const probeScript = `
import {system, world} from "@minecraft/server";
const id = ${JSON.stringify(area)};
const overworld = () => world.getDimension("overworld");
const corner = (x, z) => ({x, y: 0, z});
const areaOptions = (from, to = from) => ({dimension: overworld(), from, to});
const probe = (op, value) => console.warn("RESTORE_PROBE " + JSON.stringify({op, value}));
export async function seed() {
  // On the second boot, leave a loaded, same-name Script API area immediately before initialize.
  if (world.getDynamicProperty("test:booted")) {
    const manager = world.tickingAreaManager;
    await manager.createTickingArea(id, areaOptions(corner(1024, 1024)));
    probe("seed", manager.hasTickingArea(id));
  } else {
    world.setDynamicProperty("test:booted", true);
  }
}
// The first boot refuses only the rectangle at (128, 128), as if it had not loaded in time.
export function createArea(id, options) {
  if (options.from.x === 128 && !world.getDynamicProperty("test:refused")) {
    world.setDynamicProperty("test:refused", true);
    return Promise.reject(Error("refused by the test"));
  }
  return world.tickingAreaManager.createTickingArea(id, options);
}
// After "interrupt", entity restoration waits while a command arrives, as it would for a large map.
export async function createSlowArea(id, options) {
  if (world.getDynamicProperty("test:interrupted")) {
    world.setDynamicProperty("test:interrupted", undefined);
    await system.waitTicks(20);
    const result = overworld().runCommand("je2be:run test:once 0 0 0 0 0 1 minecraft:overworld");
    await system.waitTicks(40);
    probe("launched", {successCount: result.successCount});
  }
  return world.tickingAreaManager.createTickingArea(id, options);
}
export function seedNothing() {}
const reloaded = [];
export function seedReloads() {
  world.afterEvents.entityLoad.subscribe(({entity}) => { if (entity.isValid) reloaded.push(...entity.getTags()); });
}
export async function seedBusy() {
  // Leave fewer than 64 chunks available, as permanent areas would.
  const manager = world.tickingAreaManager;
  for (let used = 0; used <= manager.maxChunkCount - 64; used += 32) {
    const pos = corner(2048 + used * 16, 2048);
    await manager.createTickingArea("test_busy_" + used, areaOptions(pos, corner(pos.x + 7 * 16, pos.z + 3 * 16)));
  }
  const room = manager.maxChunkCount - manager.chunkCount;
  let reason;
  try { await manager.createTickingArea("test_over", areaOptions(corner(128, 128), corner(240, 240))); }
  catch (error) { reason = error.reason; }
  probe("capacity", {room, reason, after: manager.maxChunkCount - manager.chunkCount});
}
system.afterEvents.scriptEventReceive.subscribe(async ({id: event, message: op}) => {
  if (event !== "je2be:restore_probe") return;
  const manager = world.tickingAreaManager;
  try {
    if (op === "duplicate") {
      const pos = corner(1024, 1024);
      await manager.createTickingArea(id, areaOptions(pos));
      let error;
      try { await manager.createTickingArea(id, areaOptions(corner(2048, 2048))); }
      catch (cause) { error = String(cause); }
      probe(op, {error, present: manager.hasTickingArea(id), chunks: manager.chunkCount, max: manager.maxChunkCount});
    } else if (op === "status") {
      probe(op, {present: manager.hasTickingArea(id), initialized: world.getDynamicProperty("je2be:initialized") ?? false});
    } else if (op === "interrupt") {
      // As if the entities had been saved without the progress of their restore.
      world.setDynamicProperty("je2be:initialized", undefined);
      world.setDynamicProperty("je2be:entity_progress", undefined);
      world.setDynamicProperty("test:interrupted", true);
      probe(op, true);
    } else if (op === "reloads") {
      await system.waitTicks(20);
      probe(op, {reloaded, present: overworld().getEntities({type: "je2be:marker"}).flatMap(entity => entity.getTags())});
    } else if (op === "ordinary") {
      await manager.createTickingArea("ordinary", areaOptions(corner(112, 112), corner(144, 144)));
      probe(op, overworld().getEntities().flatMap(entity => {
        const uuid = entity.getDynamicProperty("je2be:java_uuid");
        return uuid ? [entity.typeId + " " + uuid] : [];
      }).sort());
      manager.removeTickingArea("ordinary");
    } else if (op === "snapshot") {
      // Load the two placement ranges for observation after the runtime has removed its temporary area.
      const positions = [corner(128, 128), corner(240, 240), corner(384, 384), corner(544, 544)];
      for (const [index, pos] of positions.entries()) await manager.createTickingArea("snapshot_" + index, areaOptions(pos));
      probe(op, overworld().getEntities({type: "je2be:marker"}).flatMap(entity => entity.getTags()).sort());
      for (const [index] of positions.entries()) manager.removeTickingArea("snapshot_" + index);
    } else if (op === "grid") {
      for (const area of manager.getAllTickingAreas()) manager.removeTickingArea(area);
      await system.waitTicks(1);
      await manager.createTickingArea("grid", areaOptions(corner(128, 128), corner(240, 240)));
      await manager.createTickingArea("grid_distant", areaOptions(corner(384, 384)));
      probe(op, overworld().getEntities({type: "je2be:marker"}).flatMap(entity => entity.getTags()).sort());
    } else if (op === "rectangle" || op === "individual") {
      const origin = op === "rectangle" ? 512 : 768;
      const positions = Array.from({length: 64}, (_, i) => corner(origin + 16 * (i >> 3), origin + 16 * (i % 8)));
      let spawned = 0;
      const startTick = system.currentTick;
      const startMs = Date.now();
      function spawn(pos) {
        overworld().spawnEntity("minecraft:armor_stand", {...pos, y: 64}).remove();
        spawned++;
      }
      if (op === "rectangle") {
        await manager.createTickingArea(id, areaOptions(positions[0], positions[63]));
        for (const pos of positions) spawn(pos);
        manager.removeTickingArea(id);
      } else {
        for (const pos of positions) {
          await manager.createTickingArea(id, areaOptions(pos));
          spawn(pos);
          manager.removeTickingArea(id);
          await system.waitTicks(1);
        }
      }
      probe(op, {spawned, ticks: system.currentTick - startTick, ms: Date.now() - startMs});
    }
  } catch (cause) {
    probe(op, {error: String(cause)});
  }
});
`;

async function probe<T>(bds: BedrockServer, op: string, send = true): Promise<T> {
  if (send) bds.console(`scriptevent je2be:restore_probe ${op}`);
  const mark = `RESTORE_PROBE {"op":"${op}",`;
  const line = await bds.waitForLog(line => line.includes(mark), 30_000, op)
    .catch(error => { throw Error(String(error) + "\n" + bds.log.slice(-15).join("\n")); });
  return JSON.parse(line.slice(line.indexOf(mark) + "RESTORE_PROBE ".length)).value as T;
}

const marker = (x: number, z: number, tag: string, markerNbt?: string): PlacedEntity => ({
  dimension: "overworld", type: "je2be:marker", pos: {x, y: 64, z}, rot: {x: 0, y: 0},
  persistent: true, tags: [tag], scores: [], equipment: [], markerNbt,
});

/** Run a probe function at the entry to the actual generated startup code. */
function seedStartup(dir: string, seed: string, rewrite = (source: string) => source, createArea = "createArea") {
  const path = join(dir, "behavior_packs/je2be_init/scripts/main.js");
  const source = readFileSync(path, "utf8");
  const entry = ".afterEvents.worldLoad.subscribe(() => {";
  expect(source.split(entry)).toHaveLength(2);
  writeFileSync(path, `import {${seed} as testSeed, ${createArea} as testCreateArea} from "./probe.js";\n` +
    rewrite(source).replace(entry, ".afterEvents.worldLoad.subscribe(async () => {\n  await testSeed();"));
}

function hookCreateArea(source: string) {
  const create = /\w+\.tickingAreaManager\.createTickingArea\(/g;
  expect(source.match(create)).toHaveLength(1);
  return source.replace(create, "testCreateArea(");
}

async function withPack(name: string, configure: (dir: string) => void, run: (server: BedrockServer) => Promise<void>) {
  const dir = mkdtempSync(join(paths.servers, name));
  try {
    configure(dir);
    const pack = join(dir, "behavior_packs", "je2be_init");
    writeFileSync(join(pack, "scripts/probe.js"), probeScript);
    const server = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false, betaApis: false});
    await run(server);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

it("measures duplicate names, forced restart and 64-chunk rectangle loading", async () => {
  await withPack("restore-area-", dir => {
    writeInitPack(dir);
    const path = join(dir, "behavior_packs/je2be_init/manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(path, JSON.stringify(manifest));
  }, async bds => {
    try {
      const duplicate = await probe(bds, "duplicate");
      expect(duplicate).toMatchObject({error: expect.stringMatching(/already|exist|duplicat/i), present: true, chunks: 1});
      await bds.saveHold();
      bds.console("save resume");
      bds = await bds.restart({kill: true});
      expect(await probe(bds, "status")).toMatchObject({present: false});
      const rectangle = await probe(bds, "rectangle");
      const individual = await probe(bds, "individual");
      expect(rectangle).toMatchObject({spawned: 64});
      expect(individual).toMatchObject({spawned: 64});
      console.log(JSON.stringify({duplicate, rectangle, individual}));
    } finally {
      await bds.stop();
    }
  });
});

function commandWire() {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  return (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
  };
}

it("retries only an unloaded rectangle and starts datapacks and chains despite an invalid marker", async () => {
  await withPack("restore-runtime-", dir => {
    const wire = commandWire();
    const entities = [marker(128, 128, "invalid", "{"), marker(128, 128, "first"), marker(240, 240, "second"), marker(384, 384, "distant"), marker(544, 544, "far")];
    const datapacks = {schemaVersion: 1, packs: [{
      functions: {"test:load": [wire("scoreboard players add loaded restore_test 1")],
        "test:tick": [wire("scoreboard players add ticks restore_test 1")]},
      tags: {"minecraft:load": {values: ["test:load"]}, "minecraft:tick": {values: ["test:tick"]}},
    }]};
    writeInitPack(dir, {objectives: [{objective: "restore_test", scores: []}], entities, datapacks, chains: {
      "chain@restore": {dimension: "minecraft:overworld", nativeCommands: [], blocks: [{
        pos: [0, 64, 0], facing: "south", auto: true, conditional: false,
        command: wire("scoreboard players add chain restore_test 1"),
      }]},
    }});
    seedStartup(dir, "seed", hookCreateArea);
  }, async bds => {
    const assertRunning = async (boots: number) => {
      expect((await bds.exec('je2be:run "chain@restore" 0 64 0 0 64 1 minecraft:overworld')).result?.successCount).toBe(1);
      await expect.poll(async () => {
        const {result} = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
        return Object.fromEntries(result?.find(row => row.objective === "restore_test")?.scores.map(
          ({participant, score}) => [participant, score],
        ) ?? []);
      }).toMatchObject({loaded: boots, chain: boots, ticks: expect.toSatisfy((ticks: number) => ticks > 0)});
    };
    try {
      await bds.waitForLog(line => line.includes("entity restore batch deferred"), 30_000, "deferred rectangle");
      const first = await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "partial initialization");
      expect(first).toMatch(/0 entity errors, 2 ticking areas .* 1 batches deferred/);
      await assertRunning(1);
      await bds.waitForLog(line => line.includes("[je2be] starting without 3 of 5 entities: 1 areas did not load"), 30_000, "missing entities");
      expect(await probe(bds, "status")).toEqual({present: false, initialized: false});
      expect(await probe(bds, "snapshot")).toEqual(["distant", "far"]);

      bds = await bds.restart();
      expect(await probe(bds, "seed", false)).toBe(true);
      const second = await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "retried initialization");
      expect(second).toMatch(/1 entity errors, 1 ticking areas .* 0 batches deferred/);
      await bds.waitForLog(line => line.includes('"field":"spawn"') && line.includes('"type":"je2be:marker"'), 30_000, "invalid marker");
      await assertRunning(2);
      expect(await probe(bds, "status")).toEqual({present: false, initialized: true});
      expect(await probe(bds, "snapshot")).toEqual(["distant", "far", "first", "second"]);
      console.log(second);
    } finally {
      await bds.stop();
    }
  });
});

it("restores an 8x8 chunk batch in smaller rectangles on the first boot when fewer than 64 chunks are free", async () => {
  const grid = Array.from({length: 64}, (_, i) => marker(128 + 16 * (i >> 3), 128 + 16 * (i % 8), `grid_${i}`));
  const entities = [...grid, marker(384, 384, "distant")];
  await withPack("restore-split-", dir => {
    writeInitPack(dir, {entities});
    seedStartup(dir, "seedBusy");
  }, async bds => {
    try {
      const capacity = await probe<{room: number}>(bds, "capacity", false);
      expect(capacity).toEqual({room: 44, reason: "OverChunkLimit", after: 44});
      const line = await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "initialization");
      // 8x5 and 8x3 chunks, then the distant chunk.
      expect(line).toMatch(/0 entity errors, 3 ticking areas .* 0 batches deferred/);
      expect(bds.log.some(line => line.includes("entity restore batch deferred"))).toBe(false);
      expect(await probe(bds, "status")).toEqual({present: false, initialized: true});
      expect(await probe(bds, "grid")).toEqual(entities.flatMap(entity => entity.tags).sort());
      console.log(JSON.stringify(capacity), line);
    } finally {
      await bds.stop();
    }
  });
});

it("keeps launches that arrive during an interrupted restore and does not place ordinary entities twice (#857)", async () => {
  const types = ["minecraft:armor_stand", "minecraft:pig", "minecraft:villager_v2"];
  const entities = types.map((type, index): PlacedEntity => ({
    dimension: "overworld", type, uuid: `00000000-0000-4000-8000-00000000000${index}`, pos: {x: 130.5 + index * 4, y: -60, z: 130.5},
    rot: {x: 0, y: 0}, persistent: true, tags: [`ordinary_${index}`], scores: [], equipment: [],
  }));
  const placed = entities.map(({type, uuid}) => `${type} ${uuid}`);
  await withPack("restore-launches-", dir => {
    const wire = commandWire();
    const functions = {
      // A launch that ran before load would be reset here.
      "test:load": ["scoreboard players set once launches 0", "scoreboard players set repeat launches 0", "scoreboard players set ticks launches 0"],
      "test:once": ["scoreboard players add once launches 1"],
      "test:repeat": ["scoreboard players add repeat launches 1"],
      "test:tick": [
        "execute if score ticks launches matches 0 run scoreboard players operation first_once launches = once launches",
        "execute if score ticks launches matches 0 run scoreboard players operation first_repeat launches = repeat launches",
        "execute if score ticks launches matches 1 run scoreboard players operation second_once launches = once launches",
        "scoreboard players add ticks launches 1",
      ],
    };
    writeInitPack(dir, {objectives: [{objective: "launches", scores: []}], entities, datapacks: {schemaVersion: 1, packs: [{
      functions: Object.fromEntries(Object.entries(functions).map(([id, lines]) => [id, lines.map(wire)])),
      tags: {"minecraft:load": {values: ["test:load"]}, "minecraft:tick": {values: ["test:tick"]}},
    }]}});
    seedStartup(dir, "seedNothing", hookCreateArea, "createSlowArea");
    const structures = join(dir, "behavior_packs/je2be_init/structures/je2be");
    mkdirSync(structures, {recursive: true});
    writeFileSync(join(structures, "repeat.mcstructure"), buildMcstructure({size: [1, 1, 1], blocks: [
      commandBlock({pos: [0, 0, 0], kind: "repeat", command: "je2be:run test:repeat ~ ~ ~ ^ ^ ^1 overworld", facing: 3, alwaysActive: true}),
    ]}));
  }, async bds => {
    const scores = async () => {
      const {result} = await bds.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
      return Object.fromEntries(result?.find(row => row.objective === "launches")?.scores.map(
        ({participant, score}) => [participant, score],
      ) ?? []) as Record<string, number>;
    };
    try {
      await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "first initialization");
      expect(await probe(bds, "ordinary")).toEqual(placed);
      expect((await bds.exec("tickingarea add 0 0 0 15 0 15 repeat")).result?.successCount).toBe(1);
      await expect.poll(async () => (await bds.exec("structure load je2be:repeat 4 -50 4")).result?.successCount, {timeout: 30_000}).toBe(1);
      await expect.poll(async () => (await scores()).repeat, {timeout: 30_000}).toBeGreaterThan(0);
      expect(await probe(bds, "interrupt")).toBe(true);

      bds = await bds.restart();
      expect(await probe(bds, "launched", false)).toEqual({successCount: 0});
      const line = await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "resumed initialization");
      expect(line).toMatch(/0 entity errors, 1 ticking areas .* 0 batches deferred/);
      await expect.poll(async () => (await scores()).ticks, {timeout: 30_000}).toBeGreaterThan(3);
      const first = await scores();
      expect(first).toMatchObject({once: 1, first_once: 0, second_once: 1});
      // The block launched on every tick of the restore, and only the launches of the started world count:
      // at most the one between load and the first tick tag, then one per tick.
      expect([0, 1]).toContain(first.first_repeat);
      expect(Math.abs(first.repeat! - first.ticks!)).toBeLessThanOrEqual(1);
      expect(await probe(bds, "ordinary")).toEqual(placed);
      expect(bds.log.filter(line => /not ready|tick stopped|initialization failed/.test(line))).toEqual([]);
      console.log(JSON.stringify(first), line);
    } finally {
      await bds.stop();
    }
  });
});

it("never releases a chunk that is loaded again by the next rectangle or a saved forceload area (#1604)", async () => {
  // The second rectangle covers the chunk of "shared", which the first one restored.
  const chunks = {forceloaded: [3, 5], west: [1, 8], shared: [2, 8], south: [2, 14], east: [3, 8]};
  const entities = Object.entries(chunks).map(([tag, [x, z]]) => marker(x! * 16 + 8, z! * 16 + 8, tag));
  await withPack("restore-overlap-", dir => {
    writeInitPack(dir, {entities, savedForceload: [{dimension: "overworld", min: {x: 3, z: 5}, max: {x: 3, z: 5}}]});
    seedStartup(dir, "seedReloads");
  }, async bds => {
    try {
      const line = await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "initialization");
      expect(line).toMatch(/0 entity errors, 2 ticking areas .* 0 batches deferred/);
      const result = await probe<{reloaded: string[]; present: string[]}>(bds, "reloads");
      expect(result.reloaded).toEqual([]);
      expect(result.present).toContain("forceloaded");
    } finally {
      await bds.stop();
    }
  });
});
