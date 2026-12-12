import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { CommandParser, nbtToPlain, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { serializeCommandIR } from "../../core/src/command/ir-codec.ts";
import { paths } from "../../bridge/src/paths.ts";

/** A BE scoreboard holding fake players only. Writes throw while BE forbids them (inside a custom command). */
class Objective {
  readonly scores = new Map<string, number>();
  constructor(readonly id: string) {}
  getParticipants() { return [...this.scores.keys()].map(displayName => ({type: "FakePlayer", displayName})); }
  getScore(participant: string | {displayName: string}) { return this.scores.get(typeof participant === "string" ? participant : participant.displayName); }
  hasParticipant(name: string) { return this.scores.has(name); }
  removeParticipant(name: string) { this.write(); return this.scores.delete(name); }
  setScore(name: string, value: number) { this.write(); this.scores.set(name, value); }
  private write() { if (fake.restricted) throw Error("setScore is not allowed in restricted execution"); }
}
const fake = vi.hoisted(() => ({objectives: new Map<string, Objective>(), restricted: false}));
vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  GameMode: {Survival: "Survival", Creative: "Creative", Adventure: "Adventure", Spectator: "Spectator"},
  world: {
    getDefaultSpawnLocation: () => ({x: 0, y: 0, z: 0}),
    scoreboard: { getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined,getObjective: (id: string) => fake.objectives.get(id)},
    getPlayers: () => [],
    getEntity: () => undefined,
    getDimension: () => ({
      isChunkLoaded: () => true,
      getBlock: () => ({typeId: "minecraft:chain_command_block", getRedstonePower: () => 0}),
      runCommand: () => { throw Error("no native command expected"); },
    }),
  },
}));
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { RuntimeSession } from "./host.ts";
import { executeChain, loadChains } from "./command-chains.ts";
import { runTick } from "./loop.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};
const chain = (x: number, commands: string[]) => loadChains({[`chain@${x}`]: {
  dimension: "minecraft:overworld", nativeCommands: [],
  blocks: commands.map((source, index) => ({pos: [x + index, -60, 8], facing: "east", conditional: false, auto: index > 0,
    command: serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: parse(source)})})),
}}).get(`chain@${x}`)!;
const launch = {position: [8.5, -59.5, 8.5] as [number, number, number], rotation: [0, 0] as [number, number], anchor: "feet" as const, dimension: "minecraft:overworld"};

beforeEach(() => { fake.objectives.clear(); fake.restricted = false; });

function setup() {
  const state = new RuntimeState();
  state.scores.addObjective("dep");
  fake.objectives.set("dep", new Objective("dep"));
  state.functions.set("m2:tick", [
    "scoreboard players add #tick dep 1",
    "scoreboard players operation #seen dep = #block dep",
    "execute store result score #mark dep run data get storage m2:dep mark",
  ].map(parse));
  state.functionTags.set("minecraft:tick", ["m2:tick"]);
  const session = new RuntimeSession(state);
  const score = (holder: string) => fake.objectives.get("dep")!.scores.get(holder);
  /** A launch from a command block, inside the custom command callback where BE forbids writes. */
  const restricted = <T>(run: () => T): T => {
    fake.restricted = true;
    try { return run(); } finally { fake.restricted = false; }
  };
  return {state, session, score, restricted};
}

it("keeps chain writes pending in the callback and shows them to the rest of the chain and to later launches in the tick", () => {
  const {state, session, score, restricted} = setup();
  session.syncScores();
  const writer = chain(8, [
    "scoreboard players add #block dep 1",
    "execute store result storage m2:dep mark int 1 run scoreboard players get #block dep",
    "scoreboard players operation #chained dep = #block dep",
  ]);
  const reader = chain(20, [
    "scoreboard players operation #other dep = #block dep",
    "execute store result score #otherMark dep run data get storage m2:dep mark",
  ]);
  expect(restricted(() => executeChain(session, writer, launch))).toEqual({success: true, result: 1});
  expect(restricted(() => executeChain(session, reader, launch))).toMatchObject({success: true});
  // Nothing reached BE inside the callbacks; the runtime state already holds every write.
  expect(score("#block")).toBeUndefined();
  expect([state.scores.get("#chained", "dep"), state.scores.get("#other", "dep"), state.scores.get("#otherMark", "dep")]).toEqual([1, 1, 1]);
  expect(nbtToPlain(state.storage.get("m2:dep")!)).toEqual({mark: 1});
});

it("projects pending scores before the tick function, which reads the command blocks' writes of the same tick", () => {
  const {state, session, score, restricted} = setup();
  session.syncScores();
  const writer = chain(8, [
    "scoreboard players add #block dep 1",
    "execute store result storage m2:dep mark int 1 run scoreboard players get #block dep",
    "execute store result score #readTick dep run scoreboard players get #tick dep",
  ]);
  const projected: (number | undefined)[] = [];
  const runQueuedChains = session.runQueuedChains.bind(session);
  // runTick runs queued chains after projecting and before the tick function and schedule.
  session.runQueuedChains = () => { projected.push(score("#block")); runQueuedChains(); };
  for (let tick = 1; tick <= 3; tick++) {
    restricted(() => executeChain(session, writer, launch));
    runTick(session);
  }
  expect(projected).toEqual([1, 2, 3]);
  // The tick function saw this tick's command-block writes; the command blocks saw the previous tick function.
  expect([score("#tick"), score("#seen"), score("#mark"), score("#readTick")]).toEqual([3, 3, 3, 2]);
  expect(state.scores.get("#readTick", "dep")).toBe(2);
});

it("lets a native command change a score between launches without losing the pending writes", () => {
  const {state, session, score, restricted} = setup();
  session.syncScores();
  restricted(() => executeChain(session, chain(8, ["scoreboard players set #block dep 5"]), launch));
  // A BE command block writes another holder between launches; the next runtime tick reads it back.
  fake.objectives.get("dep")!.scores.set("#native", 9);
  restricted(() => executeChain(session, chain(20, ["scoreboard players operation #copy dep = #block dep"]), launch));
  runTick(session);
  expect([score("#block"), score("#copy"), score("#native"), score("#seen")]).toEqual([5, 5, 9, 5]);
  expect(state.scores.get("#native", "dep")).toBe(9);
});
