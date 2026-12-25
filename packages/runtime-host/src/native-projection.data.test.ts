import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { CommandParser, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { paths } from "../../bridge/src/paths.ts";

/** A BE scoreboard holding fake players only. Each native command records the BE scores it could have read. */
class Objective {
  readonly scores = new Map<string, number>();
  constructor(readonly id: string) {}
  getParticipants() { return [...this.scores.keys()].map(displayName => ({type: "FakePlayer", displayName})); }
  getScore(participant: string | {displayName: string}) { return this.scores.get(typeof participant === "string" ? participant : participant.displayName); }
  hasParticipant(name: string) { return this.scores.has(name); }
  removeParticipant(name: string) { return this.scores.delete(name); }
  setScore(name: string, value: number) {
    fake.writes++;
    this.scores.set(name, value);
  }
}
const fake = vi.hoisted(() => ({
  objectives: new Map<string, Objective>(),
  entities: new Map<string, unknown>(),
  commands: [] as {command: string; seen: number | undefined}[],
  writes: 0,
}));
vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  GameMode: {Survival: "Survival", Creative: "Creative", Adventure: "Adventure", Spectator: "Spectator"},
  world: {
    getDefaultSpawnLocation: () => ({x: 0, y: 0, z: 0}),
    scoreboard: { getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined,
      getObjective: (id: string) => fake.objectives.get(id),
      addObjective: (id: string) => { const objective = new Objective(id); fake.objectives.set(id, objective); return objective; },
      removeObjective: (id: string) => fake.objectives.delete(id),
    },
    getPlayers: () => [],
    getEntity: (id: string) => fake.entities.get(id),
    getDimension: () => ({runCommand: (command: string) => {
      fake.commands.push({command, seen: fake.objectives.get("clock")?.scores.get("#a")});
      return {successCount: 1};
    }}),
  },
}));
import { defaultExecutionContext } from "@je2be/core";
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { RuntimeSession } from "./host.ts";
import { runFunctionTag } from "./loop.ts";
import { scoreBlindTerminal } from "./native.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};

function session(lines: string[], natives: Record<string, string>) {
  const state = new RuntimeState();
  state.functions.set("test:tick", lines.map(parse));
  state.functionTags.set("minecraft:tick", ["test:tick"]);
  state.scores.addObjective("clock");
  fake.objectives.set("clock", new Objective("clock"));
  const runtime = new RuntimeSession(state, source => natives[source] === undefined ? undefined : {command: natives[source]!, completion: "synchronous"});
  return {runtime, run: () => runFunctionTag(runtime, "minecraft:tick")};
}

beforeEach(() => {
  fake.objectives.clear();
  fake.entities.clear();
  fake.commands.length = 0;
  fake.writes = 0;
});

it("projects scores before a delegated command that can read them, and not before block writes or particles (#648)", () => {
  const {run} = session([
    "scoreboard players set #a clock 1",
    "setblock 1 2 3 minecraft:stone",
    "scoreboard players set #a clock 2",
    "fill 1 2 3 4 5 6 minecraft:air",
    "scoreboard players set #a clock 3",
    "effect clear @e[scores={clock=3}]",
    "scoreboard players set #a clock 4",
    "particle minecraft:flame 1 2 3",
  ], {
    "setblock 1 2 3 minecraft:stone": "setblock 1 2 3 stone",
    "fill 1 2 3 4 5 6 minecraft:air": "fill 1 2 3 4 5 6 air",
    "effect clear @e[scores={clock=3}]": "effect clear @e[scores={clock=3}]",
    "particle minecraft:flame 1 2 3": "particle minecraft:basic_flame_particle 1 2 3",
  });
  run();
  const prefix = "execute in overworld positioned 0.0 0.0 0.0 rotated 0.0 0.0 anchored feet run ";
  expect(fake.commands.map(({command, seen}) => [command, seen])).toEqual([
    // Absolute block writes need no execution context but the dimension.
    ["setblock 1 2 3 stone", undefined],
    ["fill 1 2 3 4 5 6 air", undefined],
    // A selector can read scores: every earlier change is on BE first.
    [prefix + "effect clear @e[scores={clock=3}]", 3],
    [prefix + "particle minecraft:basic_flame_particle 1 2 3", 3],
  ]);
  expect(fake.objectives.get("clock")!.scores.get("#a")).toBe(4);
  // One projection before the effect command and one after the function.
  expect(fake.writes).toBe(2);
});

it("projects before a delegated particle with viewers or any other terminal, and keeps their context", () => {
  const particle = "particle minecraft:flame 1 2 3 0 0 0 1 1 force @a[scores={clock=5}]";
  const {run} = session([
    "scoreboard players set #a clock 5",
    particle,
    "scoreboard players set #a clock 6",
    "say hi",
  ], {
    [particle]: "particle minecraft:basic_flame_particle 1 2 3",
    "say hi": "say hi",
  });
  run();
  expect(fake.commands.map(entry => entry.seen)).toEqual([5, 6]);
  expect(fake.commands.every(entry => entry.command.startsWith("execute in overworld positioned "))).toBe(true);
});

it("needs no projection before tag and tp of a plain @s, and needs one before any other target (#1365)", () => {
  fake.entities.set("7", {isValid: true, dimension: {id: "minecraft:nether"}});
  const blind = (source: string, dimension = "minecraft:the_nether", executor: string | undefined = "7") =>
    scoreBlindTerminal(parse(source).command!, {...defaultExecutionContext(), dimension, executor});
  for (const source of ["tp @s ~ ~ ~1", "tp ~ ~ ~1", "teleport @s 1 2 3 90 0", "tp @s 1 2 3 facing 4 5 6", "tag @s add a", "tag @s remove a"]) expect(blind(source), source).toBe(true);
  for (const source of ["tp @s @e[scores={clock=5},limit=1]", "tp @s[scores={clock=5}] ~ ~ ~1", "tp @e[scores={clock=5}] 1 2 3", "tp @s 1 2 3 facing entity @e[scores={clock=5},limit=1]",
    "tp Steve 1 2 3", "tag @s[scores={clock=5}] add a", "tag @e[scores={clock=5}] add a", "kill @s"]) expect(blind(source), source).toBe(false);
  // An entity that leaves the dimension can be out of reach at once.
  expect(blind("tp @s 1 2 3", "minecraft:overworld")).toBe(false);
  expect(blind("tp @s 1 2 3", "minecraft:the_nether", "8")).toBe(false);
  expect(blind("tag @s add a", "minecraft:overworld")).toBe(true);
});

it("projects once for several changes around a tag of @s (#1365)", () => {
  const {run} = session(["scoreboard players set #a clock 1", "tag @s add a", "scoreboard players set #a clock 2"], {"tag @s add a": "tag @s add a"});
  run();
  // The runtime selects the target itself (#1506).
  expect(fake.commands).toEqual([]);
  expect(fake.writes).toBe(1);
  expect(fake.objectives.get("clock")!.scores.get("#a")).toBe(2);
});

it("reuses prepared lines across ticks without changing their results", () => {
  const {runtime, run} = session([
    "scoreboard players add #a clock 1",
    "execute if score #a clock matches 2.. run scoreboard players add #b clock 10",
    "setblock 1 2 3 minecraft:stone",
  ], {"setblock 1 2 3 minecraft:stone": "setblock 1 2 3 stone"});
  for (let i = 0; i < 3; i++) run();
  expect(runtime.state.scores.get("#a", "clock")).toBe(3);
  expect(runtime.state.scores.get("#b", "clock")).toBe(20);
  expect(fake.objectives.get("clock")!.scores.get("#b")).toBe(20);
  expect(fake.commands).toHaveLength(3);
});

it("keeps the execution context for a block write with relative coordinates", () => {
  const {run} = session(["execute positioned 10 20 30 run setblock ~ ~1 ~ minecraft:stone"], {"execute positioned 10 20 30 run setblock ~ ~1 ~ minecraft:stone": "setblock ~ ~1 ~ stone"});
  run();
  expect(fake.commands.map(entry => entry.command)).toEqual(["execute in overworld positioned 10.5 20.0 30.5 rotated 0.0 0.0 anchored feet run setblock ~ ~1 ~ stone"]);
});
