import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths } from "@je2be/bridge";
import { writeInitPack } from "@je2be/converter";
import { CommandParser, serializeCommandIR, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { createSimulatedPlayerPack, spawnSimulatedPlayers } from "../../bridge/src/simulated-player.ts";
import { waitBedrockTicks } from "../../bridge/src/poc-kit.ts";

const player = "BarProbe";
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const line = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
};
const title = 'title @a actionbar "map text"';
const functions = {
  "t:show": ['bossbar add t:bar {"text":"Boss","color":"gold"}', "bossbar set t:bar max 10", "bossbar set t:bar value 3", "bossbar set t:bar color red",
    "bossbar set t:bar style notched_10", `bossbar set t:bar players ${player}`],
  // Commands run by BE need the writable phase of a tick, which a direct launch does not have.
  "t:start_title": ["schedule function t:title 1t"],
  "t:title": [title, "bossbar set t:bar value 4"],
  "t:hide": ["bossbar set t:bar visible false"],
};

// The client's drawing is out of reach here: this checks that BDS accepts the text and who receives it (#949).
it("sends boss bars to the action bar of their players and yields to a converted title", async () => {
  const dir = mkdtempSync(join(paths.servers, "bossbars-"));
  const players = createSimulatedPlayerPack([player, "Other"], true);
  try {
    writeInitPack(dir, {datapacks: {schemaVersion: 1, packs: [{
      functions: Object.fromEntries(Object.entries(functions).map(([id, lines]) => [id, lines.map(line)])), tags: {},
    }]}, nativeCommands: [[title, 'titleraw @a actionbar {"rawtext":[{"text":"map text"}]}']]});
    const scripts = join(dir, "behavior_packs/je2be_init/scripts");
    writeFileSync(join(scripts, "runtime.js"), readFileSync(join(scripts, "main.js")));
    writeFileSync(join(scripts, "main.js"), `
import { ScreenDisplay, system, world } from "@minecraft/server";
import "./runtime.js";
const send = ScreenDisplay.prototype.setActionBar;
ScreenDisplay.prototype.setActionBar = function (text) {
  send.call(this, text);
  const owner = world.getAllPlayers().find(p => p.onScreenDisplay === this)?.name;
  console.warn("ACTION_BAR " + JSON.stringify({tick: system.currentTick, owner, text: text.rawtext.map(part => part.text).join("")}));
};
`);
    const bds = await BedrockServer.start({behaviorPacks: [join(dir, "behavior_packs/je2be_init"), players], betaApis: true});
    try {
      await spawnSimulatedPlayers(bds, [player, "Other"], true);
      const run = async (id: string, ticks: number) => {
        const from = bds.log.length;
        const result = await bds.exec(`je2be:run ${id} 0 0 0 0 0 1 overworld`);
        expect(result, id).toMatchObject({ok: true});
        await waitBedrockTicks(bds, ticks);
        return bds.log.slice(from).filter(text => text.includes("ACTION_BAR "))
          .map(text => JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {tick: number; owner?: string; text: string});
      };
      const bar = (filled: number) => `§6Boss§r\n§c${"█".repeat(filled)}§8${"█".repeat(10 - filled)}§r`;
      const shown = await run("t:show", 50);
      expect(shown.length).toBeGreaterThanOrEqual(2);
      expect(new Set(shown.map(entry => entry.text))).toEqual(new Set([bar(3)]));
      expect(shown[1]!.tick - shown[0]!.tick).toBe(20);
      // One player has the bar, so one text is sent at a time.
      expect(new Set(shown.map(entry => entry.tick)).size).toBe(shown.length);

      // A refresh may come before the scheduled title. After it, the new value waits.
      const early = await run("t:start_title", 40);
      expect(early.length).toBeLessThanOrEqual(1);
      expect(early.every(entry => entry.text === bar(3))).toBe(true);
      await expect.poll(() => bds.log.some(text => text.includes("ACTION_BAR ") && text.includes("█".repeat(4) + "§8")), {timeout: 10_000}).toBe(true);

      const cleared = await run("t:hide", 30);
      expect(cleared.map(entry => entry.text)).toEqual([""]);
      expect(bds.log.filter(text => text.includes("tick stopped"))).toEqual([]);
    } finally { await bds.stop(); }
  } finally {
    rmSync(dir, {recursive: true, force: true});
    rmSync(players, {recursive: true, force: true});
  }
}, 120_000);
