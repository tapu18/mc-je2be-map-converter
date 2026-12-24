import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { CommandParser, toCommandIR } from "@je2be/core";
import { expect, it } from "vitest";
import { jsonLines, waitForLog } from "../../bridge/src/poc-kit.ts";

const LOADED = 5, UNLOADED = 5000;

// A `tp @s` within the dimension runs before the scores changed so far are written to BE (#1365). They must still reach the
// entity in the same tick, and a later command that reads scores must see them. BE loses an entity sent to an unloaded chunk
// of another dimension at once, so there the scores are written first.
it("writes the scores changed before a tp @s to the entity in the same tick, even in an unloaded chunk", async () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), {textFormat: "snbt"});
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
    return toCommandIR(source, parsed.nodes);
  };
  const cases = {
    near: "tp @s ~ ~ ~1",
    unloaded: `tp @s ${UNLOADED} 100 ${UNLOADED}`,
    nether: "execute in minecraft:the_nether run tp @s 5 100 5",
    netherUnloaded: `execute in minecraft:the_nether run tp @s ${UNLOADED} 100 ${UNLOADED}`,
    netherSame: "execute in minecraft:the_nether run tp @s ~ ~ ~1",
    netherSameUnloaded: `execute in minecraft:the_nether run tp @s ${UNLOADED} 100 ${UNLOADED}`,
    overworldUnloaded: `execute in minecraft:overworld run tp @s ${UNLOADED} 100 ${UNLOADED}`,
  };
  /** Where the entity starts. */
  const starts: Record<string, string> = {netherSame: "nether", netherSameUnloaded: "nether", overworldUnloaded: "nether"};
  const functions = Object.fromEntries(Object.entries(cases).map(([name, tp]) => [name, [
    "scoreboard players set @s blind 1", "tag @s add blind_moved", tp, "scoreboard players add @s blind 1",
  ].map(parse)]));
  const reads = ["scoreboard players set @s blind 7", "tp @s ~ ~ ~1", "tag @e[type=minecraft:armor_stand,scores={blind=7}] add blind_seen"].map(parse);
  const wire = JSON.stringify({functions, starts, reads, call: parse("function test:run")}, (_key, value) => value instanceof Map ? {entries: [...value]} : value);
  const root = mkdtempSync(join(tmpdir(), "je2be-blind-tp-"));
  try {
    writeInitPack(root);
    const pack = join(root, "behavior_packs", "je2be_init"), main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    writeFileSync(main, `
import { system, world } from "@minecraft/server";
import { RuntimeSession } from "./runtime.js";
const {functions, starts, reads, call} = JSON.parse(${JSON.stringify(wire)}, (_key, value) => Array.isArray(value?.entries) ? new Map(value.entries) : value);
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
  if (id !== "je2be:blind_tp") return;
  const reports = {};
  try {
    const overworld = world.getDimension("overworld"), tick = system.currentTick;
    const objective = world.scoreboard.addObjective("blind", "blind");
    const run = (lines, start = "overworld") => {
      const stand = world.getDimension(start).spawnEntity("minecraft:armor_stand", {x: ${LOADED}.5, y: 100, z: ${LOADED}.5});
      const runtime = new RuntimeSession(undefined, undefined, {rewriteNative: true});
      runtime.state.scores.addObjective("blind");
      runtime.state.functions.set("test:run", lines);
      const {host} = runtime.state, {runNative} = host;
      let before = null; // what BE holds when the tp runs
      host.runNative = (command, ...rest) => {
        if (command.name === "tp" && objective.hasParticipant(stand)) before = objective.getScore(stand);
        return runNative(command, ...rest);
      };
      const result = runtime.execute(call, {executor: stand.id, position: [${LOADED}.5, 100, ${LOADED}.5], dimension: start === "nether" ? "minecraft:the_nether" : "minecraft:overworld", rotation: [0, 0], anchor: "feet"});
      const found = world.getEntity(stand.id);
      const written = found ? objective.getScore(found) : null;
      for (const participant of objective.getParticipants()) objective.removeParticipant(participant);
      return {
        status: result.status, projection: result.projection, found: found?.isValid ?? false,
        at: found && [found.dimension.id, Math.floor(found.location.x), Math.floor(found.location.z)],
        tags: found?.getTags(), before, written, runtime: runtime.state.scores.get(stand.id, "blind"),
      };
    };
    for (const [name, lines] of Object.entries(functions)) reports[name] = run(lines, starts[name]);
    reports.reads = run(reads);
    reports.sameTick = system.currentTick === tick;
  } catch (error) { reports.error = String(error) + error.stack; }
  console.warn("BLIND_TP " + JSON.stringify(reports));
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("gamerule doMobSpawning false");
      for (const dimension of ["overworld", "nether"] as const) {
        expect((await bds.exec(`tickingarea add 0 100 0 15 100 15 blind_${dimension}`, dimension)).result?.successCount).toBe(1);
        await expect.poll(async () => (await bds.request<boolean>("loaded", {pos: [LOADED, 100, LOADED], dimension})).result, {timeout: 30_000}).toBe(true);
      }
      bds.console("scriptevent je2be:blind_tp");
      await waitForLog(bds.log, line => line.includes("BLIND_TP ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [result] = jsonLines(bds.log, "BLIND_TP");
      const moved = (at: unknown[], before: number | null = null) => ({status: "executed", projection: {ok: true}, found: true, at, tags: ["blind_moved"], before, written: 2, runtime: 2});
      expect(result).toEqual({
        near: moved(["minecraft:overworld", LOADED, LOADED + 1]),
        unloaded: moved(["minecraft:overworld", UNLOADED, UNLOADED]),
        nether: moved(["minecraft:nether", LOADED, LOADED], 1),
        netherSame: moved(["minecraft:nether", LOADED, LOADED + 1]),
        netherSameUnloaded: moved(["minecraft:nether", UNLOADED, UNLOADED]),
        reads: {...moved(["minecraft:overworld", LOADED, LOADED + 1]), tags: ["blind_seen"], written: 7, runtime: 7},
        // The first change reached BE before the entity left.
        netherUnloaded: {status: "executed", projection: {ok: true}, found: false, before: 1, written: null, runtime: 1},
        overworldUnloaded: {status: "executed", projection: {ok: true}, found: false, before: 1, written: null, runtime: 1},
        sameTick: true,
      });
    } finally { await bds.stop(); }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
