import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode, type PlacedEntity } from "@je2be/core";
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
    // Leave less than 64 chunks available so the distant rectangle can still be restored.
    const manager = world.tickingAreaManager;
    for (let used = 0; used <= manager.maxChunkCount - 64; used += 32) {
      const pos = corner(2048 + used * 16, 2048);
      await manager.createTickingArea("test_busy_" + used, areaOptions(pos, corner(pos.x + 7 * 16, pos.z + 3 * 16)));
    }
    probe("capacity", manager.maxChunkCount - manager.chunkCount);
  }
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
    } else if (op === "snapshot") {
      // Load the two placement ranges for observation after the runtime has removed its temporary area.
      const positions = [corner(128, 128), corner(240, 240), corner(384, 384), corner(544, 544)];
      for (const [index, pos] of positions.entries()) await manager.createTickingArea("snapshot_" + index, areaOptions(pos));
      probe(op, overworld().getEntities({type: "je2be:marker"}).flatMap(entity => entity.getTags()).sort());
      for (const [index] of positions.entries()) manager.removeTickingArea("snapshot_" + index);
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
    writeInitPack(dir, []);
    const path = join(dir, "behavior_packs/je2be_init/manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(path, JSON.stringify(manifest));
  }, async bds => {
    try {
      const duplicate = await probe(bds, "duplicate");
      expect(duplicate).toMatchObject({error: expect.stringMatching(/already|exist|duplicat/i), present: true, chunks: 1});
      bds.console("save hold");
      bds.console("save query");
      await bds.waitForLog(line => line.includes("Files are now ready to be copied"), 30_000, "save query");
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

it("retries only an unloaded rectangle and starts datapacks and chains despite an invalid marker", async () => {
  await withPack("restore-runtime-", dir => {
    const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
    const wire = (source: string) => {
      const parsed = parser.parse(source);
      if (!parsed.ok) throw Error(parsed.error.message);
      return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
    };
    const marker = (x: number, z: number, tag: string, markerNbt?: string): PlacedEntity => ({
      dimension: "overworld", type: "je2be:marker", pos: {x, y: 64, z}, rot: {x: 0, y: 0},
      persistent: true, tags: [tag], scores: [], equipment: [], markerNbt,
    });
    const entities = [marker(128, 128, "invalid", "{"), marker(128, 128, "first"), marker(240, 240, "second"), marker(384, 384, "distant"), marker(544, 544, "far")];
    const datapacks = {schemaVersion: 1, packs: [{
      functions: {"test:load": [wire("scoreboard players add loaded restore_test 1")],
        "test:tick": [wire("scoreboard players add ticks restore_test 1")]},
      tags: {"minecraft:load": {values: ["test:load"]}, "minecraft:tick": {values: ["test:tick"]}},
    }]};
    writeInitPack(dir, [{objective: "restore_test", scores: []}], entities, JSON.stringify(datapacks), "[]", [], {
      "chain@restore": {dimension: "minecraft:overworld", nativeCommands: [], blocks: [{
        pos: [0, 64, 0], facing: "south", auto: true, conditional: false,
        command: wire("scoreboard players add chain restore_test 1"),
      }]},
    });
    // Seed engine state at the entry to the actual generated startup code.
    const path = join(dir, "behavior_packs/je2be_init/scripts/main.js");
    const source = readFileSync(path, "utf8");
    const entry = ".afterEvents.worldLoad.subscribe(() => {\n  initialize(";
    expect(source).toContain(entry);
    writeFileSync(path, 'import {seed} from "./probe.js";\n' +
      source.replace(entry, ".afterEvents.worldLoad.subscribe(async () => {\n  await seed();\n  initialize("));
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
      const capacity = await probe<number>(bds, "capacity", false);
      expect(capacity).toBeGreaterThanOrEqual(4);
      expect(capacity).toBeLessThan(64);
      await bds.waitForLog(line => line.includes("entity restore batch deferred"), 30_000, "deferred rectangle");
      const first = await bds.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "partial initialization");
      expect(first).toMatch(/0 entity errors, 2 ticking areas .* 1 batches deferred/);
      await assertRunning(1);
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
