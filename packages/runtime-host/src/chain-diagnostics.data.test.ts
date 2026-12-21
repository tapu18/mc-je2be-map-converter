import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { CommandParser, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { serializeCommandIR } from "../../core/src/command/ir-codec.ts";
import { paths } from "../../bridge/src/paths.ts";

// A repeating command block launches its chain every tick; a block that fails the same way is reported once (#959).

vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  GameMode: {}, CommandPermissionLevel: {Any: 0, GameDirectors: 1}, CustomCommandParamType: {}, CustomCommandStatus: {}, EntityHealCause: {}, EquipmentSlot: {},
  system: {currentTick: 0},
  world: {
    getDefaultSpawnLocation: () => ({x: 0, y: 0, z: 0}),
    scoreboard: {getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined,
      getObjective: () => undefined},
    getPlayers: () => [],
    getDimension: () => ({isChunkLoaded: () => true, getBlock: () => ({typeId: "minecraft:chain_command_block", getRedstonePower: () => 0}),
      runCommand: () => ({successCount: 1})}),
  },
}));
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { executeChain, loadChains } from "./command-chains.ts";
import { Diagnostics } from "./diagnostics.ts";
import { RuntimeSession } from "./host.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const serialize = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: toCommandIR(source, parsed.nodes)});
};
const launch = {position: [8.5, -59.5, 8.5] as [number, number, number], rotation: [0, 0] as [number, number], anchor: "feet" as const, dimension: "minecraft:overworld"};
const chains = loadChains({"chain@0": {
  dimension: "minecraft:overworld", nativeCommands: [],
  blocks: ["execute if entity @s", "execute summon minecraft:pig run say hi", "execute summon minecraft:cow run say hi"]
    .map((source, index) => ({pos: [8 + index, -60, 8] as [number, number, number], facing: "east" as const, conditional: false, auto: index > 0, command: serialize(source)})),
}});

let warnings: string[];
beforeEach(() => { warnings = []; });

function session() {
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined});
  return new RuntimeSession(state, undefined, {diagnostics: new Diagnostics(message => warnings.push(message))});
}

it("reports each unsupported chain block once however many ticks its chain runs", () => {
  const runtime = session();
  for (let tick = 0; tick < 20; tick++) executeChain(runtime, chains.get("chain@0")!, launch);
  expect(warnings).toEqual([
    "[je2be] chain block minecraft:overworld 9 -60 8: unsupported execute step",
    "[je2be] chain block minecraft:overworld 10 -60 8: unsupported execute step",
  ]);
  // The detailed mode starts over, so that the block appears next to the failures it reports.
  runtime.diagnostics.setDetailed(true);
  for (let tick = 0; tick < 5; tick++) executeChain(runtime, chains.get("chain@0")!, launch);
  expect(warnings).toHaveLength(4);
});

it("matches the line that smoke:corpus counts as CHAIN_DIAGNOSTIC", () => {
  executeChain(session(), chains.get("chain@0")!, launch);
  expect(warnings[0]).toMatch(/\[je2be\] (?:chain block .*: |.*unknown (?:head|command) outcome)/);
});
