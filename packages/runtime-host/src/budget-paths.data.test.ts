import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { CommandParser, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { serializeCommandIR } from "../../core/src/command/ir-codec.ts";
import { readAdvancementDefinition } from "../../core/src/features/advancement/state.ts";
import { paths } from "../../bridge/src/paths.ts";

// Every path that runs converted commands must report an exceeded budget, and a tick must not commit what it left (#873).

class Objective {
  readonly scores = new Map<string, number>();
  constructor(readonly id: string) {}
  getParticipants() { return [...this.scores.keys()].map(displayName => ({type: "FakePlayer", displayName})); }
  getScore(participant: string | {displayName: string}) { return this.scores.get(typeof participant === "string" ? participant : participant.displayName); }
  hasParticipant(name: string) { return this.scores.has(name); }
  removeParticipant(name: string) { return this.scores.delete(name); }
  setScore(name: string, value: number) { this.scores.set(name, value); }
}
const fake = vi.hoisted(() => ({objectives: new Map<string, Objective>(), players: [] as unknown[]}));
vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  GameMode: {Survival: "Survival", Creative: "Creative", Adventure: "Adventure", Spectator: "Spectator"},
  CommandPermissionLevel: {Any: 0, GameDirectors: 1}, CustomCommandParamType: {}, CustomCommandStatus: {}, EntityHealCause: {}, EquipmentSlot: {},
  system: {currentTick: 0, waitTicks: async () => {}},
  world: {
    getDefaultSpawnLocation: () => ({x: 0, y: 0, z: 0}),
    scoreboard: {getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined,
      getObjective: (id: string) => fake.objectives.get(id)},
    getPlayers: () => fake.players,
    getEntity: () => fake.players[0],
    getDimension: () => ({isChunkLoaded: () => true, getBlock: () => ({typeId: "minecraft:chain_command_block", getRedstonePower: () => 0}),
      runCommand: () => ({successCount: 1})}),
  },
}));
import type { Player } from "@minecraft/server";
import { defaultExecutionBudget, functionCall, RuntimeState } from "../../core/src/runtime/command.ts";
import { dispatchAdvancement } from "./advancement-triggers.ts";
import { ClickForms } from "./click-forms.ts";
import { executeChain, loadChains } from "./command-chains.ts";
import { RuntimeSession } from "./host.ts";
import { runChain, runFunction } from "./launcher.ts";
import { startTicking, type Scheduler } from "./loop.ts";
import { registerRewrite } from "./rewrites.ts";
import { runSignClick } from "./sign-clicks.ts";
import { launchTimeBudgetMs } from "./tick-budget.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};
const serialize = (source: string) => serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir: parse(source)});
const launch = {position: [8.5, -59.5, 8.5] as [number, number, number], rotation: [0, 0] as [number, number], anchor: "feet" as const, dimension: "minecraft:overworld"};
const player = {id: "p", typeId: "minecraft:player", name: "Probe", isValid: true, location: {x: 0, y: 0, z: 0}, dimension: {id: "minecraft:overworld"},
  commandPermissionLevel: 1, getTags: () => [], getRotation: () => ({x: 0, y: 0}), getComponent: () => undefined, getGameMode: () => "Survival", sendMessage: vi.fn()};
const entity = {id: "p", type: "minecraft:player", name: "Probe", tags: [], position: [0, 0, 0] as [number, number, number],
  rotation: [0, 0] as [number, number], dimension: "minecraft:overworld", eyeHeight: 1.62};

const {instructions, branches} = defaultExecutionBudget;
/** A function that stops halfway through each limit, after it wrote a score. */
const overruns = [
  ["branch", `#test:many`, /branch budget exceeded at test:over line 2 \(function #test:many\): 10001 branches/],
  ["instruction", `#test:wides`, /instruction budget exceeded at test:wide line \d+ /],
  ["depth", `test:loop`, /depth budget exceeded at test:loop line 1 /],
] as const;

const warn = vi.spyOn(console, "warn");
const warnings = () => warn.mock.calls.map(([message]) => String(message));
beforeEach(() => {
  fake.objectives.clear();
  fake.players = [];
  warn.mockReset().mockImplementation(() => {});
  player.sendMessage.mockClear();
});

function setup(callee: string) {
  const state = new RuntimeState({entities: () => [entity], readBlock: () => undefined});
  state.scores.addObjective("n");
  fake.objectives.set("n", new Objective("n"));
  const functions: Record<string, string[]> = {
    "test:over": ["scoreboard players set #partial n 1", `function ${callee}`, "scoreboard players set #done n 1"],
    "test:noop": [], "test:loop": ["function test:loop"],
    "test:wide": Array<string>(Math.ceil(instructions / 100)).fill("scoreboard players add #wide n 1"),
  };
  for (const [id, lines] of Object.entries(functions)) state.functions.set(id, lines.map(parse));
  state.functionTags.set("test:many", Array<string>(branches).fill("test:noop").concat("test:noop"));
  state.functionTags.set("test:wides", Array<string>(101).fill("test:wide"));
  const session = new RuntimeSession(state);
  const commit = vi.fn(), stopped: string[] = [];
  let callback: (() => void) | undefined;
  const scheduler: Scheduler = {runInterval: run => { callback = run; return 1; }, clearRun: () => { callback = undefined; }};
  const ticking = (finish?: () => void) => {
    startTicking(session, commit, scheduler, message => { stopped.push(message); }, Date.now, undefined, finish);
    return {tick: () => callback?.(), running: () => callback !== undefined};
  };
  return {state, session, commit, stopped, ticking, score: (holder: string) => state.scores.get(holder, "n")};
}
const chain = (...commands: string[]) => loadChains({"chain@0": {
  dimension: "minecraft:overworld", nativeCommands: [],
  blocks: commands.map((source, index) => ({pos: [8 + index, -60, 8] as [number, number, number], facing: "east" as const, conditional: false, auto: index > 0, command: serialize(source)})),
}}).get("chain@0")!;
const reward = (state: RuntimeState) => state.advancements.setDefinitions(new Map([["test:a",
  readAdvancementDefinition({criteria: {a: {trigger: "minecraft:tick"}}, rewards: {function: "test:over"}})!]]));

it.each(overruns)("stops the tick without a commit when a queued chain exceeds the %s budget", (_, callee, detail) => {
  const {session, commit, stopped, ticking, score} = setup(callee);
  const {tick, running} = ticking();
  session.queueChain(() => { executeChain(session, chain("function test:over", "scoreboard players set #next n 1"), launch, "writable"); });
  tick();
  expect(stopped).toEqual([expect.stringMatching(detail)]);
  expect([score("#partial"), score("#done"), score("#next")]).toEqual([1, undefined, undefined]);
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
  expect(session.isConsistent).toBe(false);
});

it.each(overruns)("stops the runtime before the next commit when a chain exceeds the %s budget in the launch callback", (_, callee, detail) => {
  const {session, commit, ticking, score} = setup(callee);
  const {tick, running} = ticking();
  expect(() => runChain(session, "chain@0", chain("function test:over", "scoreboard players set #next n 1"), launch)).toThrow(detail);
  expect(warnings()).toEqual([expect.stringMatching(detail)]);
  expect(warnings()[0]).toContain("[je2be] runtime stopped: chain@0: function test:over: ");
  expect(score("#next")).toBeUndefined();
  tick();
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
});

it.each(overruns)("stops the runtime before the next commit when a function launched directly exceeds the %s budget", (_, callee, detail) => {
  const {session, commit, ticking, score} = setup(callee);
  const {tick, running} = ticking();
  // Default diagnostics: the stop does not depend on the diagnostics mode (#1109).
  expect(() => runFunction(session, "test:over", launch)).toThrow(detail);
  expect(warnings()).toEqual([expect.stringMatching(detail)]);
  expect(warnings()[0]).toContain("[je2be] runtime stopped: test:over: function test:over: ");
  expect([score("#partial"), score("#done")]).toEqual([1, undefined]);
  expect(session.isConsistent).toBe(false);
  tick();
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
});

it("runs a function launched directly within the budgets", () => {
  const {session, score} = setup("test:noop");
  expect(runFunction(session, "test:over", launch)).not.toHaveProperty("budget");
  expect([score("#partial"), score("#done")]).toEqual([1, 1]);
  expect(warnings()).toEqual([]);
  expect(session.isConsistent).toBe(true);
});

it.each(overruns)("stops the runtime when a Bedrock implementation's event handler calls a function that exceeds the %s budget (#1173)", (_, callee, detail) => {
  const {session, commit, ticking, score} = setup(callee);
  const {tick, running} = ticking();
  // Outside a tick and outside `executeWritable`, as from a handler `Rewrite.start` subscribed.
  const result = session.rewriteHost.runFunction("test:over", launch);
  expect(result).toEqual({success: false, error: expect.stringMatching(detail)});
  expect(warnings()).toEqual([expect.stringMatching(detail)]);
  expect(warnings()[0]).toContain("[je2be] runtime stopped: Bedrock implementation: function test:over: ");
  expect([score("#partial"), score("#done")]).toEqual([1, undefined]);
  expect(session.isConsistent).toBe(false);
  tick();
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
});

it("stops the runtime when a Bedrock implementation's event handler calls a function that exceeds the time budget (#1173)", () => {
  const {session, score} = setup("test:noop");
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    session.state.functions.set("test:slow", ["scoreboard players set #partial n 1", "scoreboard players set #slow n 1", "scoreboard players set #done n 1"].map(parse));
    // Each line takes the whole budget.
    const original = session.state.scores.set.bind(session.state.scores);
    session.state.scores.set = (...args: Parameters<typeof original>) => { now += launchTimeBudgetMs; return original(...args); };
    expect(session.rewriteHost.runFunction("test:slow", launch)).toEqual({success: false, error: expect.stringMatching(/^time budget exceeded at test:slow line 2 /)});
  } finally { clock.mockRestore(); }
  expect(warnings()).toEqual([expect.stringContaining("[je2be] runtime stopped: Bedrock implementation: function test:slow: time budget exceeded")]);
  expect([score("#partial"), score("#done")]).toEqual([1, undefined]);
  expect(session.isConsistent).toBe(false);
});

it("runs a function a Bedrock implementation's event handler calls within the budgets (#1173)", () => {
  const {session, score} = setup("test:noop");
  expect(session.rewriteHost.runFunction("test:over", launch)).not.toHaveProperty("budget");
  expect([score("#partial"), score("#done")]).toEqual([1, 1]);
  expect(warnings()).toEqual([]);
  expect(session.isConsistent).toBe(true);
});

it.each(overruns)("stops the tick without a commit when an advancement reward exceeds the %s budget", (_, callee, detail) => {
  const {state, commit, stopped, ticking, score} = setup(callee);
  reward(state);
  fake.players = [player];
  const {tick, running} = ticking();
  tick();
  expect(stopped).toEqual([expect.stringMatching(detail)]);
  expect(stopped[0]).toContain("advancement grant @s only test:a a: ");
  expect([score("#partial"), score("#done")]).toEqual([1, undefined]);
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
});

/** `test:native` is a Bedrock implementation that calls `test:over` and goes on whatever it returned. */
function nested(callee: string) {
  const world = setup(callee);
  registerRewrite("nested", ["test:native"], {functions: {"test:native": ({runFunction, scores}) => {
    runFunction("test:over");
    scores.set("#returned", "n", 1);
    return 1;
  }}});
  world.state.bedrockFunctions.add("test:native");
  world.state.functions.set("test:native", []);
  world.state.functions.set("test:outer", ["function test:native", "scoreboard players set #next n 1"].map(parse));
  return world;
}

it.each(overruns)("stops the tick without a commit when a function inside a Bedrock implementation exceeds the %s budget (#1364)", (_, callee, detail) => {
  const {state, session, commit, stopped, ticking, score} = nested(callee);
  state.functionTags.set("minecraft:tick", ["test:outer"]);
  const {tick, running} = ticking();
  tick();
  expect(stopped).toEqual([expect.stringMatching(detail)]);
  expect([score("#partial"), score("#done"), score("#next")]).toEqual([1, undefined, undefined]);
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
  expect(session.isConsistent).toBe(false);
});

it.each(overruns)("stops the tick without a commit when a queued launch of a Bedrock implementation exceeds the %s budget (#1364)", (_, callee, detail) => {
  const {session, commit, stopped, ticking} = nested(callee);
  const {tick, running} = ticking();
  session.queueChain(() => { session.executeQueued(functionCall("test:native"), launch); });
  tick();
  expect(stopped).toEqual([expect.stringMatching(detail)]);
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
});

it("commits a tick whose Bedrock implementation calls a function within the budgets (#1364)", () => {
  const {state, commit, stopped, ticking, score} = nested("test:noop");
  state.functionTags.set("minecraft:tick", ["test:outer"]);
  const {tick, running} = ticking();
  tick();
  expect(stopped).toEqual([]);
  expect([score("#done"), score("#returned"), score("#next")]).toEqual([1, 1, 1]);
  expect(commit).toHaveBeenCalledOnce();
  expect(running()).toBe(true);
});

it("gives a command run without limits outside a tick a deadline of its own (#1364)", () => {
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now += launchTimeBudgetMs / 10);
  try {
    const failure = {success: false, error: "time budget exceeded"};
    expect(setup("#test:many").session.execute(functionCall("test:over"), launch)).toMatchObject({status: "executed", core: failure});
    expect(setup("#test:many").session.executeRestricted(functionCall("test:over"), launch)).toMatchObject(failure);
  } finally { clock.mockRestore(); }
});

it("does not commit when work after the tick functions halts the session without throwing", () => {
  const {session, commit, stopped, ticking} = setup("test:noop");
  const {tick, running} = ticking(() => session.halt());
  tick();
  expect(commit).not.toHaveBeenCalled();
  expect(running()).toBe(false);
  expect(stopped).toEqual([expect.stringContaining("session halted before state commit")]);
});

it.each(overruns)("reports a sign click line that exceeds the %s budget and runs the next line", (_, callee, detail) => {
  const {session, score} = setup(callee);
  const lines = ["function test:over", "scoreboard players set #next n 1"].map(source => ({command: serialize(source)}));
  expect(runSignClick(session, player as unknown as Player, "minecraft:overworld", [1, 2, 3], lines)).toBe(2);
  expect(warnings()).toEqual([expect.stringMatching(detail)]);
  expect(warnings()[0]).toContain("[je2be] sign click minecraft:overworld 1 2 3: function test:over: ");
  expect(score("#next")).toBe(1);
  expect(session.isConsistent).toBe(true);
});

async function choose(session: RuntimeSession) {
  const ir = parse("tellraw @s {text:'choose'}");
  const text = ir.command!.nodes[1]!.value;
  if (text?.kind !== "text") throw Error("not text");
  text.clicks = {chat: "tellraw @s x", choices: [{label: "over", command: serialize("function test:over"), permission: "operator"}]};
  fake.players = [player];
  expect(new ClickForms(session, async () => ({canceled: false, selection: 0})).display(ir, {...launch, executor: "p"})).toEqual({success: true, result: 1});
  await vi.waitFor(() => expect(player.sendMessage).toHaveBeenCalledOnce());
}

it.each(overruns)("reports a click form choice that exceeds the %s budget", async (_, callee, detail) => {
  const {session} = setup(callee);
  await choose(session);
  expect(warnings()).toEqual([expect.stringMatching(detail)]);
  expect(warnings()[0]).toContain("[je2be] click form: function test:over: ");
  expect(session.isConsistent).toBe(true);
});

it("stops work outside a tick at its own deadline", () => {
  // Each reading of the clock takes a tenth of the budget, so a path without a deadline would complete.
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now += launchTimeBudgetMs / 10);
  try {
    const over = /time budget exceeded at test:(?:many|noop|over)/;
    const sign = setup("#test:many");
    runSignClick(sign.session, player as unknown as Player, "minecraft:overworld", [1, 2, 3], [{command: serialize("function test:over")}]);
    expect(warnings()).toEqual([expect.stringMatching(over)]);
    warn.mockClear();
    const event = setup("#test:many");
    reward(event.state);
    expect(() => dispatchAdvancement(event.session, {trigger: "tick", player: entity})).toThrow(over);
    const launched = setup("#test:many");
    expect(() => executeChain(launched.session, chain("function test:over"), launch)).toThrow(over);
    const direct = setup("#test:many");
    expect(() => runFunction(direct.session, "test:over", launch)).toThrow(over);
    expect(direct.session.isConsistent).toBe(false);
  } finally { clock.mockRestore(); }
});

it("stops a click form choice at its own deadline", async () => {
  const {session} = setup("#test:many");
  let late = 0;
  // Jump past the deadline once the choice has begun.
  const execute = session.execute.bind(session);
  const clock = vi.spyOn(Date, "now").mockImplementation(() => late);
  session.execute = (...args) => { late = launchTimeBudgetMs; return execute(...args); };
  try { await choose(session); } finally { clock.mockRestore(); }
  expect(warnings()).toEqual([expect.stringMatching(/click form: function test:over: time budget exceeded/)]);
});
