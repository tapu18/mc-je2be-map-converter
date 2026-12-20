import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../../bridge/src/simulated-player.ts";
import { waitBedrockTicks } from "../../bridge/src/poc-kit.ts";

const player = "ViewProbe";
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const line = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
};
const functions = {
  // Moving a player needs the writable phase of a tick, which a direct launch does not have.
  "t:once": ["schedule function t:look 1t"],
  "t:look": [`spectate @e[tag=cam,limit=1] ${player}`],
  "t:stop": ["schedule function t:release 1t"],
  "t:release": [`execute as ${player} run spectate`],
};
type Call = {call: "set"; preset: string; location: {x: number; y: number; z: number}; rotation: {x: number; y: number}} | {call: "clear"};

// The scenarios compare where the player is. This checks the camera BDS is given (#1137); the client's picture is out of reach.
it("gives BDS a camera at the target's eyes that follows it, and clears it once", async () => {
  const dir = mkdtempSync(join(paths.servers, "spectators-"));
  const players = createSimulatedPlayerPack([player], true);
  try {
    writeInitPack(dir, [], [], {schemaVersion: 1, packs: [{
      functions: Object.fromEntries(Object.entries(functions).map(([id, lines]) => [id, lines.map(line)])), tags: {},
    }]}, "[]", []);
    const scripts = join(dir, "behavior_packs/je2be_init/scripts");
    writeFileSync(join(scripts, "runtime.js"), readFileSync(join(scripts, "main.js")));
    writeFileSync(join(scripts, "main.js"), `
import { Camera } from "@minecraft/server";
import "./runtime.js";
const {setCamera, clear} = Camera.prototype;
Camera.prototype.setCamera = function (preset, options) {
  setCamera.call(this, preset, options);
  console.warn("CAMERA " + JSON.stringify({call: "set", preset, ...options}));
};
Camera.prototype.clear = function () {
  clear.call(this);
  console.warn("CAMERA " + JSON.stringify({call: "clear"}));
};
`);
    const bds = await BedrockServer.start({behaviorPacks: [join(dir, "behavior_packs/je2be_init"), players], betaApis: true});
    try {
      await spawnSimulatedPlayers(bds, [player], true);
      const calls = async (act: () => Promise<unknown>, ticks: number): Promise<Call[]> => {
        const from = bds.log.length;
        await act();
        await waitBedrockTicks(bds, ticks);
        return bds.log.slice(from).filter(text => text.includes("CAMERA ")).map(text => JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Call);
      };
      const exec = async (command: string) => expect(await bds.exec(command), command).toMatchObject({ok: true});
      const run = (id: string) => exec(`je2be:run ${id} 0 0 0 0 0 1 overworld`);
      await exec(`gamemode spectator ${player}`);
      await exec("summon armor_stand 12.5 -60 12.5 90 0");
      await exec("tag @e[type=armor_stand] add cam");

      const started = await calls(() => run("t:once"), 10);
      expect(started[0]).toMatchObject({call: "set", preset: "minecraft:free", location: {x: 12.5, z: 12.5}, rotation: {x: 0, y: 90}});
      expect((started[0] as Extract<Call, {call: "set"}>).location.y).toBeCloseTo(-58.2225, 3);

      const moved = await calls(() => exec("tp @e[tag=cam] 14.5 -60 12.5 45 0"), 10);
      expect(moved.at(-1)).toMatchObject({call: "set", location: {x: 14.5, z: 12.5}, rotation: {y: 45}});

      // A camera that stands still is sent again now and then.
      const still = await calls(async () => {}, 45);
      expect(still.length).toBeGreaterThanOrEqual(2);
      expect(still.length).toBeLessThanOrEqual(4);

      expect((await calls(() => run("t:stop"), 25)).filter(({call}) => call === "clear")).toHaveLength(1);
      expect(await calls(async () => {}, 25)).toEqual([]);

      // The console moves the player outside the runtime, like a command block that BE keeps.
      await calls(() => run("t:once"), 10);
      const sent = await calls(() => exec(`tp ${player} 40.5 -55 40.5`), 25);
      expect(sent.filter(({call}) => call === "clear")).toHaveLength(1);
      expect(await bds.exec(`execute positioned 40.5 -55 40.5 run testfor @a[name=${player},r=3]`)).toMatchObject({ok: true, result: {successCount: 1}});

      await calls(() => run("t:once"), 5);
      const adventure = await calls(() => exec(`gamemode adventure ${player}`), 25);
      expect(adventure.at(-1)).toEqual({call: "clear"});
      expect(adventure.filter(({call}) => call === "clear")).toHaveLength(1);
      expect(bds.log.filter(text => /tick stopped|spectate failed/.test(text))).toEqual([]);
    } finally { await bds.stop(); }
  } finally {
    rmSync(dir, {recursive: true, force: true});
    rmSync(players, {recursive: true, force: true});
  }
}, 120_000);
