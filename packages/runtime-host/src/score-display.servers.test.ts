import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { CommandParser, RuntimeState, executeCommand, nbtToPlain, readScoreboard, toCommandIR } from "@je2be/core";
import { SCRIPT_API_VERSION, readGzipNbt } from "@je2be/converter";
import { commitState, restoreState, type Properties } from "./persistence.ts";
import { scoreboardView } from "@je2be/core/host";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), {textFormat: "snbt"});
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};
const lines = [
  "scoreboard objectives setdisplay sidebar shown",
  "scoreboard objectives setdisplay list shown",
  "scoreboard objectives modify shown displayname 'Changed'",
  "scoreboard objectives modify shown displayname 'Changed'",
  "scoreboard players display name fake shown 'Alias'",
  "scoreboard players display name fake shown",
  "scoreboard players display name new shown 'New'",
  "scoreboard players reset new shown",
  "scoreboard objectives setdisplay sidebar other",
  "scoreboard objectives setdisplay sidebar",
  "scoreboard objectives setdisplay sidebar",
  "scoreboard objectives setdisplay below_name shown",
];

it("compares display metadata, result and success with saved Java state and committed restoration (#386)", async () => {
  const java = await JavaServer.start();
  const state = new RuntimeState();
  const values = new Map<string, string>();
  const properties: Properties = {get: key => values.get(key), set: (key, value) => { if (value === undefined) values.delete(key); else values.set(key, value); }};
  try {
    for (const line of ["scoreboard objectives add shown dummy 'Initial'", "scoreboard objectives add other dummy", "scoreboard objectives add results dummy", "scoreboard players set fake shown 17"]) {
      await java.exec(line);
      expect(executeCommand(state, parse(line))).toMatchObject({success: true});
    }
    for (const line of lines) {
      const result = executeCommand(state, parse(line));
      await java.exec(`execute store success score success results run execute store result score result results run ${line}`);
      await java.exec("save-all flush");
      const nbt = readGzipNbt(join(java.worldDirectory, "data/minecraft/scoreboard.dat"));
      const saved = readScoreboard(nbt as Parameters<typeof readScoreboard>[0]);
      const observed = Object.fromEntries(saved.find(o => o.objective === "results")!.scores.map(s => [s.participant, s.score]));
      expect(result, line).toMatchObject(observed.success ? {success: true, result: observed.result} : {success: false});
      const shown = saved.find(o => o.objective === "shown")!;
      expect(state.scores.displayNames.get("shown"), line).toBe(shown.display?.displayName);
      expect([...state.scores.objectives.get("shown")!].sort(), line).toEqual(shown.scores.map(s => [s.participant, s.score]).sort());
      expect([...state.scores.playerNames.get("shown")!].sort(), JSON.stringify(nbtToPlain(nbt))).toEqual(shown.display?.playerNames ?? []);
      expect([...state.scores.displaySlots].sort(), line).toEqual(saved.flatMap(o => (o.display?.slots ?? []).map(slot => [slot, o.objective])).sort());
      commitState(properties, state);
      expect(scoreboardView(restoreState(properties)!.scores), line).toEqual(scoreboardView(state.scores));
    }
  } finally { await java.stop(); }
});

it("recreates objective labels preserving identities, offline values, slots and committed restart state on BDS (#386)", async () => {
  const pack = mkdtempSync(join(paths.servers, "score-display-"));
  let bds: BedrockServer | undefined;
  try {
    mkdirSync(join(pack, "scripts"));
    cpSync(new URL("../pack/scripts/main.js", import.meta.url), join(pack, "scripts/main.js"));
    writeFileSync(join(pack, "scripts/data.js"), "export const objectives=[]; export const entities=[]; export const nativeCommands=[];\n");
    writeFileSync(join(pack, "scripts/storage.js"), "export const storage=[];\n");
    writeFileSync(join(pack, "scripts/datapacks.js"), "export const datapacks={schemaVersion:1,packs:[]};\n");
    writeFileSync(join(pack, "manifest.json"), JSON.stringify({format_version: 2,
      header: {name: "score display probe", description: "#386", uuid: "df940bfd-4075-4fcf-9e76-7d9fe90ef5aa", version: [0, 1, 0], min_engine_version: [1, 26, 60]},
      modules: [{type: "script", language: "javascript", uuid: "091f8816-4440-43cf-9e37-96b3c2a1a919", version: [0, 1, 0], entry: "scripts/probe.js"}],
      dependencies: [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}, {module_name: "@minecraft/server-ui", version: "2.0.0"}, {module_name: "@minecraft/server-gametest", version: "1.0.0-beta"}],
    }));
    const setup = ["scoreboard objectives add shown trigger 'Initial'", "scoreboard objectives setdisplay sidebar shown", "scoreboard players set fake shown 17", "scoreboard players set removed shown 41"];
    writeFileSync(join(pack, "scripts/probe.js"), `
import {world, system, DisplaySlotId} from "@minecraft/server";
import {spawnSimulatedPlayer} from "@minecraft/server-gametest";
import {session as runtime, commitState} from "./main.js";
const properties = {get: key => world.getDynamicProperty(key), set: (key,value) => world.setDynamicProperty(key,value)};
const run = (session, ir) => {
  const result = session.execute(ir);
  if (result.status !== "executed" || !(result.core.success || result.core.error === "no result") || !result.projection.ok) throw Error(JSON.stringify(result));
};
const describe = state => {
  const o = world.scoreboard.getObjective("shown");
  return {name: o.displayName, sidebar: world.scoreboard.getObjectiveAtDisplaySlot(DisplaySlotId.Sidebar)?.objective.id,
    fake: o.getScore("fake"), removed: o.hasParticipant("removed"), runtimeName: state.scores.displayNames.get("shown"),
    aliases: [...state.scores.playerNames.get("shown")], enabled: [...state.scores.triggers.get("shown")]};
};
world.afterEvents.worldLoad.subscribe(() => system.run(async () => {
  try {
    await new Promise(resolve => system.runTimeout(resolve, 10));
    if (!runtime) throw Error("runtime did not initialize");
    if (runtime.state.scores.objectives.has("shown")) {
      console.warn("DISPLAY_RESTORED " + JSON.stringify(describe(runtime.state)));
      return;
    }
    const session = runtime;
    for (const ir of ${JSON.stringify(setup.map(parse))}) run(session, ir);
    const p = spawnSimulatedPlayer({dimension: world.getDimension("overworld"), x:0,y:-59,z:0}, "Leaver");
    const stand = world.getDimension("overworld").spawnEntity("minecraft:armor_stand", {x:1,y:-59,z:0});
    await new Promise(resolve => system.runTimeout(resolve, 5));
    let o = world.scoreboard.getObjective("shown");
    o.setScore(p, 23); o.setScore(stand, 31);
    const own = p.scoreboardIdentity, entity = stand.scoreboardIdentity;
    const ownId = own.id, entityId = entity.id;
    const attempt = action => { try { action(); return "accepted"; } catch { return "rejected"; } };
    const readonly = {objective: attempt(() => o.displayName = "Native change"), holder: attempt(() => own.displayName = "Alias")};
    session.syncScores();
    if (session.state.scores.get("Leaver", "shown") !== 23) throw Error("online value not captured");
    p.disconnect();
    await new Promise(resolve => system.runTimeout(resolve, 10));
    session.syncScores();
    session.state.functions.set("test:display", ${JSON.stringify([
      "scoreboard players add fake shown 5",
      "scoreboard players reset removed shown",
      "scoreboard objectives modify shown displayname 'Changed'",
      "scoreboard players display name fake shown 'Alias'",
      "scoreboard players enable fake shown",
    ].map(parse))});
    run(session, ${JSON.stringify(parse("function test:display"))});
    o = world.scoreboard.getObjective("shown");
    const currentOwn = o.getParticipants().find(p => p.id === ownId);
    const currentEntity = o.getParticipants().find(p => p.id === entityId);
    const recreated = {offline: currentOwn ? o.getScore(currentOwn) : null, entity: o.getScore(stand), ownValid: currentOwn?.isValid ?? false, entityValid: currentEntity?.isValid ?? false,
      ownId, entityId, participants: o.getParticipants().map(p => p.id), details: o.getScores().map(({participant:p,score}) => [p.type,p.displayName,p.id,score])};
    const context = {position:[0,-59,0], rotation:[0,0], anchor:"feet", dimension:"minecraft:overworld"};
    const queuedValue = session.executeRestricted(${JSON.stringify(parse("scoreboard players add fake shown 2"))}, context);
    const queuedName = session.executeRestricted(${JSON.stringify(parse("scoreboard objectives modify shown displayname 'Queued'"))}, context);
    if (!queuedValue.success || !queuedName.success || o.displayName !== "Changed" || o.getScore("fake") !== 22) throw Error("restricted display projected too early");
    if (session.state.scores.displayNames.get("shown") !== "Queued" || session.state.scores.get("fake", "shown") !== 24) throw Error("restricted core state missing");
    session.syncScores();
    commitState(properties, session.state);
    console.warn("DISPLAY_CREATED " + JSON.stringify({state: describe(session.state), recreated, readonly}));
  } catch (error) { console.warn("DISPLAY_ERROR " + error + " " + error.stack); }
}));
`);
    bds = await BedrockServer.start({behaviorPacks: [pack]});
    const createdLine = await bds.waitForLog(line => /DISPLAY_CREATED |DISPLAY_ERROR /.test(line), 60_000, "display creation");
    if (createdLine.includes("DISPLAY_ERROR ")) throw Error(createdLine);
    const created = JSON.parse(createdLine.split("DISPLAY_CREATED ")[1]!);
    expect(created.state).toEqual({name: "Queued", sidebar: "shown", fake: 24, removed: false, runtimeName: "Queued", aliases: [["fake", "Alias"]], enabled: ["fake"]});
    expect(created.readonly).toEqual({objective: "rejected", holder: "rejected"});
    expect(created.recreated).toMatchObject({offline: 23, entity: 31, ownValid: true, entityValid: true});
    expect(created.recreated.participants).toEqual(expect.arrayContaining([created.recreated.ownId, created.recreated.entityId]));
    bds = await bds.restart();
    const restoredLine = await bds.waitForLog(line => /DISPLAY_RESTORED |DISPLAY_ERROR /.test(line), 60_000, "display restoration");
    if (restoredLine.includes("DISPLAY_ERROR ")) throw Error(restoredLine);
    expect(JSON.parse(restoredLine.split("DISPLAY_RESTORED ")[1]!)).toEqual(created.state);
  } finally { await bds?.stop(); rmSync(pack, {recursive: true, force: true}); }
});
