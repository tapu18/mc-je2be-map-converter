import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { CommandParser, compileMacroTemplate, nbtToPlain, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { paths } from "../../bridge/src/paths.ts";
import { loadScenarios, readGolden } from "../../bridge/src/scenario/load.ts";

/** A BE scoreboard holding fake players only, which is all these tests write. */
class Objective {
  readonly scores = new Map<string, number>();
  constructor(readonly id: string) {}
  getParticipants() { return [...this.scores.keys()].map(displayName => ({type: "FakePlayer", displayName})); }
  getScore(participant: string | {displayName: string}) { return this.scores.get(typeof participant === "string" ? participant : participant.displayName); }
  hasParticipant(name: string) { return this.scores.has(name); }
  removeParticipant(name: string) { return this.scores.delete(name); }
  setScore(name: string, value: number) {
    if (fake.failWrites) throw Error("setScore failed");
    this.scores.set(name, value);
  }
}
const fake = vi.hoisted(() => ({
  objectives: new Map<string, Objective>(),
  commands: [] as string[],
  failWrites: false,
  spawn: {x: 0, y: 0, z: 0},
}));
vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  GameMode: {Survival: "Survival", Creative: "Creative", Adventure: "Adventure", Spectator: "Spectator"},
  world: {
    getDefaultSpawnLocation: () => fake.spawn,
    scoreboard: { getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined,
      getObjective: (id: string) => fake.objectives.get(id),
      addObjective: (id: string) => { const objective = new Objective(id); fake.objectives.set(id, objective); return objective; },
      removeObjective: (id: string) => fake.objectives.delete(id),
    },
    getPlayers: () => [],
    getEntity: () => undefined,
    getDimension: () => ({runCommand: (command: string) => { fake.commands.push(command); return {successCount: 1}; }}),
  },
}));
import { defaultExecutionBudget, RuntimeState } from "../../core/src/runtime/command.ts";
import { RuntimeSession, type SessionOptions } from "./host.ts";
import { runFunctionTag, runLoad, startTicking, type Scheduler } from "./loop.ts";
import { commitState, restoreState } from "./persistence.ts";
import { probeHooks } from "./probe-hooks.ts";
import { loadTimeBudgetMs, tickTimeBudgetMs } from "./tick-budget.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(`${source}: ${parsed.error.message}`);
  return toCommandIR(source, parsed.nodes);
};
const undelegated = "particle minecraft:flame ~ ~ ~";
const stored = `execute store success score #stored clock run ${undelegated}`;

/** Run load, then start the tick loop on a scheduler the test advances by hand. */
function start(functions: Record<string, string[]>, options: SessionOptions = {failUndelegated: true}, tags: Record<string, string[]> = {}, now?: () => number, finish?: () => void) {
  const state = new RuntimeState();
  for (const [id, lines] of Object.entries(functions)) state.functions.set(id, lines.map(parse));
  for (const [id, names] of Object.entries(tags)) state.functionTags.set(id, names);
  for (const tag of ["load", "tick"]) if (state.functions.has(`test:${tag}`)) state.functionTags.set(`minecraft:${tag}`, [`test:${tag}`]);
  state.scores.addObjective("clock");
  fake.objectives.set("clock", new Objective("clock"));
  const warnings: string[] = [];
  const warn = (message: string) => { warnings.push(message); };
  const runtime = new RuntimeSession(state, source => source === "say delegated" ? {command: source, completion: "synchronous"} : undefined, {...options, warn});
  let callback: (() => void) | undefined;
  const scheduler: Scheduler = {runInterval: run => { callback = run; return 7; }, clearRun: vi.fn(() => { callback = undefined; })};
  const commit = vi.fn();
  runLoad(runtime, 0, now ?? (() => 0));
  startTicking(runtime, commit, scheduler, warn, now, undefined, finish);
  const tick = (count: number) => { for (let i = 0; i < count; i++) callback?.(); };
  const score = (holder: string) => fake.objectives.get("clock")!.scores.get(holder);
  return {runtime, scheduler, warnings, tick, score, commit, running: () => callback !== undefined};
}

beforeEach(() => {
  fake.objectives.clear();
  fake.commands.length = 0;
  fake.spawn = {x: 0, y: 0, z: 0};
  fake.failWrites = false;
});

it.each(["datapack/schedule-tick-order", "datapack/gimmick-door"])("%s follows the Java golden timing and order", id => {
  const scenario = loadScenarios().find(s => s.id === id)!;
  const {runtime, tick, running} = start({});
  const run = (source: string) => {
    const result = runtime.execute(parse(source));
    expect(result).toMatchObject({status: "executed", projection: {ok: true}});
  };
  for (const source of scenario.setup) run(source);
  for (const [name, lines] of Object.entries(scenario.datapack!.functions)) runtime.state.functions.set(name, lines.map(parse));
  for (const [name, tag] of Object.entries(scenario.datapack!.functionTags!)) {
    runtime.state.functionTags.set(name, tag.values.map(value => typeof value === "string" ? value : value.id));
  }
  runFunctionTag(runtime, "minecraft:load");
  for (const action of scenario.actions) {
    if ("run" in action) run(action.run);
    else if ("ticks" in action) tick(action.ticks);
    else throw Error("unexpected action");
  }
  expect(running()).toBe(true);
  expect({
    scores: Object.fromEntries(scenario.observe.scores!.map(id => [id, Object.fromEntries(runtime.state.scores.objectives.get(id)!)])),
    storage: Object.fromEntries(scenario.observe.storage!.map(id => [id, nbtToPlain(runtime.state.storage.get(id))])),
  }).toEqual(readGolden(scenario)!.state);
});

it("fails an undelegated line like a Java command and keeps running later lines every tick, warning once per line", () => {
  const {warnings, tick, score, running} = start({"test:tick": [
    "scoreboard players add #before clock 1",
    undelegated,
    "say delegated",
    "scoreboard players set #stored clock 5",
    stored,
    "scoreboard players add #after clock 1",
  ]});
  tick(3);
  expect(running()).toBe(true);
  expect(score("#before")).toBe(3);
  expect(score("#after")).toBe(3);
  // `execute store success` sees the failure.
  expect(score("#stored")).toBe(0);
  expect(fake.commands.filter(command => command.endsWith("run say delegated"))).toHaveLength(3);
  expect(warnings).toEqual([
    `[je2be] NO_BE_COMMAND function test:tick line 2: ${undelegated}`,
    `[je2be] NO_BE_COMMAND function test:tick line 5: ${stored}`,
  ]);
});

it("runs load, tick and scheduled functions from the current world spawn (#800)", () => {
  fake.spawn = {x: 20, y: -50, z: 30};
  const {tick} = start({
    "test:load": ["say delegated", "schedule function test:later 1t"],
    "test:tick": ["say delegated"],
    "test:later": ["say delegated"],
  });
  const at = (position: string) => expect.stringContaining(`positioned ${position} `);
  expect(fake.commands).toEqual([at("20.0 -50.0 30.0")]);
  fake.spawn = {x: 40, y: -45, z: 12};
  tick(1);
  expect(fake.commands.slice(1)).toEqual([at("40.0 -45.0 12.0"), at("40.0 -45.0 12.0")]);
});

it("names the innermost function line when the undelegated command is in a called function", () => {
  const {warnings, tick, score} = start({
    "test:tick": ["function test:inner", "scoreboard players add #after clock 1"],
    "test:inner": ["scoreboard players add #inner clock 1", undelegated],
  });
  tick(2);
  expect(score("#after")).toBe(2);
  expect(warnings).toEqual([`[je2be] NO_BE_COMMAND function test:inner line 2: ${undelegated}`]);
});

it("starts ticking when the load function has an undelegated line", () => {
  const {warnings, tick, score, running} = start({
    "test:load": [undelegated, "scoreboard players set #loaded clock 1"],
    "test:tick": ["scoreboard players add #tick clock 1"],
  });
  tick(2);
  expect(running()).toBe(true);
  expect(score("#loaded")).toBe(1);
  expect(score("#tick")).toBe(2);
  expect(warnings).toEqual([`[je2be] NO_BE_COMMAND function test:load line 1: ${undelegated}`]);
});

it("still stops on an undelegated line when the session does not fail undelegated lines", () => {
  const {runtime, scheduler, warnings, tick, score, running} = start({"test:tick": [undelegated, "scoreboard players add #after clock 1"]}, {});
  tick(2);
  expect(running()).toBe(false);
  expect(runtime.isConsistent).toBe(false);
  expect(scheduler.clearRun).toHaveBeenCalledWith(7);
  expect(score("#after")).toBeUndefined();
  expect(warnings).toEqual([expect.stringMatching(/^\[je2be\] tick stopped: .*unsupported command/)]);
});

it("still stops the tick loop when a score projection fails", () => {
  const {runtime, scheduler, warnings, tick, running} = start({"test:tick": [undelegated, "scoreboard players add #after clock 1"]});
  fake.failWrites = true;
  tick(2);
  expect(running()).toBe(false);
  expect(runtime.isConsistent).toBe(false);
  expect(scheduler.clearRun).toHaveBeenCalledWith(7);
  expect(warnings.at(-1)).toMatch(/^\[je2be\] tick stopped: .*setScore failed/);
});

it("still stops the tick loop when a budget is exceeded", () => {
  const {runtime, scheduler, warnings, tick, running} = start({
    "test:tick": [undelegated, "function test:loop"],
    "test:loop": ["function test:loop"],
  });
  tick(2);
  expect(running()).toBe(false);
  expect(runtime.isConsistent).toBe(false);
  expect(scheduler.clearRun).toHaveBeenCalledWith(7);
  expect(warnings.at(-1)).toMatch(/^\[je2be\] tick stopped: .*depth budget exceeded/);
});


it.each([
  ["depth", {"test:tick": ["scoreboard players add #before clock 1", "function test:loop"], "test:loop": ["function test:loop"]}, {},
    "depth budget exceeded at test:loop line 1 (function test:loop): 1 branches, 131 instructions, depth 129"],
  ["branch", {"test:tick": ["function #test:many"], "test:noop": []}, {"test:many": Array<string>(defaultExecutionBudget.branches).fill("test:noop")},
    `branch budget exceeded at test:tick line 1 (function #test:many): ${defaultExecutionBudget.branches + 1} branches, 2 instructions, depth 1`],
  ["instruction", {"test:tick": ["function #test:many"], "test:wide": Array<string>(1000).fill("scoreboard players add #wide clock 1")},
    {"test:many": Array<string>(101).fill("test:wide")},
    "instruction budget exceeded at test:wide line 999 (scoreboard players add #wide clock 1): 101 branches, 100001 instructions, depth 2"],
] as const)("names the function line, counts and tick time when the %s budget stops the loop (#681)", (_, functions, tags, detail) => {
  let time = 975;
  const {runtime, warnings, tick, running} = start({...functions}, undefined, {...tags}, () => (time = Math.min(time + 25, 1025)));
  tick(1);
  expect(running()).toBe(false);
  expect(runtime.isConsistent).toBe(false);
  expect(warnings).toEqual([`[je2be] tick stopped: Error: function #minecraft:tick: ${detail} (tick ran 25 ms)`]);
});

it("uses the same deadline for queued work and function lines, and skips commit on timeout", () => {
  let elapsed = 0;
  const {runtime, warnings, tick, score, commit, running} = start({"test:tick": [
    "say delegated", "scoreboard players add #after clock 1",
  ]}, undefined, {}, () => elapsed + (fake.commands.length ? 1 : 0));
  runtime.queueChain(() => { elapsed = tickTimeBudgetMs - 1; });
  tick(2);
  expect(running()).toBe(false);
  expect(runtime.isConsistent).toBe(false);
  expect(score("#after")).toBeUndefined();
  expect(commit).not.toHaveBeenCalled();
  expect(warnings).toEqual([
    `[je2be] tick stopped: Error: function #minecraft:tick: time budget exceeded at test:tick line 2 (scoreboard players add #after clock 1): 1 branches, 2 instructions, depth 1 (tick ran ${tickTimeBudgetMs} ms)`,
  ]);
});

it("keeps running with a warning when a completed state commit crosses the deadline (#873)", () => {
  let elapsed = 0;
  const {runtime, scheduler, commit, tick, warnings, running} = start({}, undefined, {}, () => elapsed);
  commit.mockImplementationOnce(() => { elapsed = tickTimeBudgetMs; });
  tick(2);
  expect(commit).toHaveBeenCalledTimes(2);
  expect(running()).toBe(true);
  expect(runtime.isConsistent).toBe(true);
  expect(scheduler.clearRun).not.toHaveBeenCalled();
  expect(warnings).toEqual([`[je2be] slow tick: ${tickTimeBudgetMs} ms including the state commit; the runtime continues`]);
});

it("keeps the previous generation when the rest of the tick crosses the deadline before the commit (#873)", () => {
  let elapsed = 0;
  const values = new Map<string, string>();
  const properties = {get: (key: string) => values.get(key), set: (key: string, value?: string) => { if (value === undefined) values.delete(key); else values.set(key, value); }};
  const finish = vi.fn();
  const {runtime, commit, tick, warnings, running} = start({"test:tick": ["scoreboard players add #n clock 1"]}, undefined, {}, () => elapsed, finish);
  commit.mockImplementation(() => { commitState(properties, runtime.state); });
  tick(1);
  finish.mockImplementation(() => { elapsed = tickTimeBudgetMs; });
  tick(2);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(running()).toBe(false);
  expect(runtime.isConsistent).toBe(false);
  expect(runtime.state.scores.get("#n", "clock")).toBe(2);
  expect(restoreState(properties)!.scores.get("#n", "clock")).toBe(1);
  expect(warnings).toEqual([`[je2be] tick stopped: Error: time budget exceeded before state commit (tick ran ${tickTimeBudgetMs} ms)`]);
});

/** A property store that counts writes by key. */
function store() {
  const values = new Map<string, string>(), written: string[] = [];
  return {values, written, properties: {get: (key: string) => values.get(key), set: (key: string, value?: string) => {
    written.push(key);
    if (value === undefined) values.delete(key); else values.set(key, value);
  }}};
}
const gametime = "execute store result score #now clock run time query gametime";

it("advances gametime every tick in a world without functions and resumes it after a restart (#877)", () => {
  const {values, properties} = store();
  const {runtime, commit, tick, running} = start({});
  commit.mockImplementation(() => { commitState(properties, runtime.state); });
  const seen: number[] = [];
  for (let i = 0; i < 4; i++) {
    expect(runtime.execute(parse(gametime))).toMatchObject({status: "executed", core: {success: true}});
    seen.push(runtime.state.scores.get("#now", "clock")!);
    tick(1);
  }
  expect(running()).toBe(true);
  expect(seen).toEqual([0, 1, 2, 3]);
  expect(values.size).toBeGreaterThan(0);
  expect(restoreState(properties)!.schedule.tick).toBe(4);
});

it("writes only the clock on idle ticks of a world with a datapack function (#877)", () => {
  const {written, properties} = store();
  const {runtime, commit, tick, running} = start({"test:load": ["scoreboard players set #a clock 1"], "test:tick": ["execute if score #a clock matches 2 run scoreboard players add #n clock 1"]});
  commit.mockImplementation(() => { commitState(properties, runtime.state); });
  tick(1);
  written.length = 0;
  tick(5);
  expect(running()).toBe(true);
  expect(written).toEqual(Array(5).fill("je2be:state:clock"));
  expect(restoreState(properties)!.schedule.tick).toBe(6);
});

const manyInLoad = (count: number) => [{"test:load": ["function #test:many", "scoreboard players set #loaded clock 1"], "test:noop": [],
  "test:tick": ["scoreboard players add #tick clock 1"]}, undefined, {"test:many": Array<string>(count).fill("test:noop")}] as const;

it("lets load fan out up to the branch limit (#873, #1364)", () => {
  const {branches} = defaultExecutionBudget;
  // The tag `#minecraft:load` spends one branch on its function.
  const {tick, score, running, warnings} = start(...manyInLoad(branches - 1));
  tick(2);
  expect(running()).toBe(true);
  expect([score("#loaded"), score("#tick")]).toEqual([1, 2]);
  expect(warnings).toEqual([]);
  expect(() => start(...manyInLoad(branches))).toThrow(
    `branch budget exceeded at test:load line 1 (function #test:many): ${branches + 1} branches`);
});

it("lets a tick fan out far past the old limit of 250, up to the branch limit (#1364)", () => {
  const {tick, score, running, warnings} = start({"test:tick": ["function #test:many", "scoreboard players add #tick clock 1"], "test:noop": []}, undefined,
    {"test:many": Array<string>(defaultExecutionBudget.branches - 1).fill("test:noop")}, () => 0);
  tick(2);
  expect(running()).toBe(true);
  expect(score("#tick")).toBe(2);
  expect(warnings).toEqual([]);
});

it("stops load at its own deadline below the watchdog's hang threshold (#873)", () => {
  expect(loadTimeBudgetMs).toBeGreaterThan(tickTimeBudgetMs);
  expect(loadTimeBudgetMs).toBeLessThan(10000);
  const [functions, options, tags] = manyInLoad(1);
  let elapsed = loadTimeBudgetMs - 1;
  expect(start(functions, options, tags, () => elapsed).score("#loaded")).toBe(1);
  elapsed = loadTimeBudgetMs;
  expect(() => start(functions, options, tags, () => elapsed)).toThrow(/^function #minecraft:load: time budget exceeded at /);
});

it("rewrites concrete native lines and diagnoses unsupported terminals without stopping the function", () => {
  const {warnings, tick, score} = start({"test:tick": [
    "tag @e[tag=shape,limit=1] add marked",
    "execute positioned 8 -60 8 run tp @e[tag=mover,limit=1] 14 -60 14",
    "team add unsupported_team",
    "particle minecraft:flame ~ ~ ~",
    "scoreboard players add #after clock 1",
  ]}, {failUndelegated: true, rewriteNative: true});
  tick(2);
  expect(score("#after")).toBe(2);
  expect(fake.commands.filter(command => command.endsWith("run tag @e[tag=shape,c=1] add marked"))).toHaveLength(2);
  expect(fake.commands.filter(command => command.endsWith("run tp @e[tag=mover,c=1] 14 -60 14"))).toHaveLength(2);
  expect(warnings).toHaveLength(2);
  expect(warnings[0]).toContain("function test:tick line 3");
  expect(warnings[0]).toContain("team の実行時書き換えは未対応");
  expect(warnings[1]).toContain("particle の実行時書き換えには対応表が必要 (#240)");
});

const entityNbt = "data get entity @s foo";
const executeStep = "execute summon minecraft:item run scoreboard players add #summoned clock 1";
const item = "item modify entity @s weapon.mainhand test:modifier";
const storedNbt = `execute store success score #nbt clock run ${entityNbt}`;
const unsupportedLines = {"test:tick": [
  "scoreboard players add #before clock 1",
  entityNbt,
  executeStep,
  item,
  "scoreboard players set #nbt clock 5",
  storedNbt,
  "scoreboard players add #after clock 1",
]};

it("fails unsupported lines in tick like a Java command and keeps the tick loop running, warning once per line (#679)", () => {
  const {runtime, warnings, tick, score, running} = start(unsupportedLines, {failUndelegated: true, continueOnUnsupported: true});
  tick(3);
  expect(running()).toBe(true);
  expect(runtime.isConsistent).toBe(true);
  expect(score("#before")).toBe(3);
  expect(score("#after")).toBe(3);
  // `execute store success` sees the failure.
  expect(score("#nbt")).toBe(0);
  expect(warnings).toEqual([
    expect.stringMatching(/^\[je2be\] UNSUPPORTED function test:tick line 2: data get entity @s foo \(unsupported entity NBT: /),
    `[je2be] UNSUPPORTED function test:tick line 3: ${executeStep} (unsupported execute step: execute summon minecraft:item (BE で召喚できない種類))`,
    expect.stringMatching(/^\[je2be\] UNSUPPORTED function test:tick line 4: item modify .* \(unsupported: item modify/),
    expect.stringMatching(/^\[je2be\] UNSUPPORTED function test:tick line 6: execute store success .* \(unsupported entity NBT: /),
  ]);
});

it("runs the rest of load and starts ticking when load and a called function have unsupported lines (#679)", () => {
  const {warnings, tick, score, running} = start({
    "test:load": ["function test:inner", entityNbt, "scoreboard players set #loaded clock 1"],
    "test:inner": [executeStep, "scoreboard players set #inner clock 1"],
    "test:tick": ["scoreboard players add #tick clock 1"],
  }, {failUndelegated: true, continueOnUnsupported: true});
  tick(2);
  expect(running()).toBe(true);
  expect(score("#inner")).toBe(1);
  expect(score("#loaded")).toBe(1);
  expect(score("#tick")).toBe(2);
  expect(warnings).toEqual([
    `[je2be] UNSUPPORTED function test:inner line 1: ${executeStep} (unsupported execute step: execute summon minecraft:item (BE で召喚できない種類))`,
    expect.stringMatching(/^\[je2be\] UNSUPPORTED function test:load line 2: data get entity @s foo/),
  ]);
});

it("keeps running scheduled functions with unsupported lines (#679)", () => {
  const {warnings, tick, score, running} = start({
    "test:load": ["schedule function test:later 1t"],
    "test:later": [entityNbt, "scoreboard players add #later clock 1", "schedule function test:later 1t"],
  }, {failUndelegated: true, continueOnUnsupported: true});
  tick(3);
  expect(running()).toBe(true);
  expect(score("#later")).toBe(3);
  expect(warnings).toEqual([expect.stringMatching(/^\[je2be\] UNSUPPORTED function test:later line 1: data get entity @s foo/)]);
});

it("returns failure for `return run` of an unsupported line and reports it once (#679)", () => {
  const {warnings, tick, score} = start({
    "test:tick": ["execute store success score #returned clock run function test:inner", "scoreboard players add #after clock 1"],
    "test:inner": [`return run ${entityNbt}`, "scoreboard players set #unreached clock 1"],
  }, {failUndelegated: true, continueOnUnsupported: true});
  fake.objectives.get("clock")!.scores.set("#returned", 5);
  tick(1);
  expect(score("#after")).toBe(1);
  expect(score("#unreached")).toBeUndefined();
  expect(score("#returned")).toBe(0);
  expect(warnings).toEqual([expect.stringMatching(/^\[je2be\] UNSUPPORTED function test:inner line 1: return run data get entity @s foo/)]);
});

it.each([
  ["tick", {"test:tick": [entityNbt, "scoreboard players add #after clock 1"]}],
  ["load", {"test:load": [entityNbt, "scoreboard players set #after clock 1"], "test:tick": ["scoreboard players add #tick clock 1"]}],
])("still stops on an unsupported line in %s without continueOnUnsupported", (tag, functions) => {
  const run = () => {
    const {runtime, scheduler, warnings, tick, score, running} = start(functions);
    tick(2);
    expect(running()).toBe(false);
    expect(runtime.isConsistent).toBe(false);
    expect(scheduler.clearRun).toHaveBeenCalledWith(7);
    expect(score("#after")).toBeUndefined();
    expect(warnings).toEqual([expect.stringMatching(/^\[je2be\] tick stopped: .*unsupported entity NBT/)]);
  };
  if (tag === "tick") run();
  else expect(run).toThrow(/unsupported entity NBT/);
});

it("still stops on a projection failure or an exceeded budget with continueOnUnsupported (#679)", () => {
  const options = {failUndelegated: true, continueOnUnsupported: true};
  const projection = start({"test:tick": [entityNbt, "scoreboard players add #after clock 1"]}, options);
  fake.failWrites = true;
  projection.tick(2);
  expect(projection.running()).toBe(false);
  expect(projection.warnings.at(-1)).toMatch(/^\[je2be\] tick stopped: .*setScore failed/);
  fake.failWrites = false;
  const budget = start({"test:tick": [entityNbt, "function test:loop"], "test:loop": ["function test:loop"]}, options);
  budget.tick(2);
  expect(budget.running()).toBe(false);
  expect(budget.runtime.isConsistent).toBe(false);
  expect(budget.warnings.at(-1)).toMatch(/^\[je2be\] tick stopped: .*depth budget exceeded/);
});

it.each(["restricted", "writable"] as const)("fails undelegated lines and delegates macro lines of functions a %s command-block chain calls (#747)", mode => {
  const macro = compileMacroTemplate(parser, "$tag @e[tag=$(t),limit=1] add marked", "26.3");
  if (!macro.ok) throw Error(macro.reason);
  const {runtime, warnings, score} = start({
    "test:fx": [undelegated, executeStep, "say delegated", "function test:macro {t:'shape'}", "scoreboard players set #after clock 1"],
    "test:macro": ["scoreboard players set #macro clock 1"],
  }, {failUndelegated: true, continueOnUnsupported: true, rewriteNative: true});
  runtime.state.functions.get("test:macro")!.unshift(macro.ir);
  // The converter puts the delegations it planned into the chain's table. Other lines are not delegated globally here.
  const chain = new Map([["say delegated", "say chain"]]);
  const context = {position: [0, 0, 0] as [number, number, number], rotation: [0, 0] as [number, number], anchor: "feet" as const, dimension: "minecraft:overworld"};
  if (mode === "restricted") {
    expect(runtime.executeRestricted(parse("function test:fx"), context, chain)).toEqual({status: "unknown"});
    // Delegations wait for the next writable sync, in order with the runtime's score changes.
    expect(fake.commands).toEqual([]);
    runtime.syncScores();
  } else {
    expect(runtime.execute(parse("function test:fx"), context, chain)).toMatchObject({status: "executed", projection: {ok: true}});
  }
  expect(runtime.isConsistent).toBe(true);
  expect(fake.commands).toEqual([expect.stringMatching(/ run say chain$/), expect.stringMatching(/ run tag @e\[tag=shape,c=1\] add marked$/)]);
  expect(score("#macro")).toBe(1);
  expect(score("#after")).toBe(1);
  expect(warnings).toEqual([
    expect.stringMatching(/^\[je2be\] NO_BE_COMMAND function test:fx line 1: particle minecraft:flame/),
    `[je2be] UNSUPPORTED function test:fx line 2: ${executeStep} (unsupported execute step: execute summon minecraft:item (BE で召喚できない種類))`,
  ]);
});

it("names the function line whose `execute store` target could not be written, once (#905)", () => {
  const store = "execute store result block 0 0 0 is_waxed byte 1 run scoreboard players get #before clock";
  const {runtime, warnings, tick, running} = start({"test:tick": ["scoreboard players add #before clock 1", "function test:inner", store], "test:inner": ["return 1"]});
  // The sign exists when the line starts and refuses the value at its end.
  runtime.state.host!.blockNbtStore = () => () => ({success: false, error: "sign is gone"});
  tick(2);
  expect(running()).toBe(true);
  expect(warnings).toEqual(["[je2be] STORE_FAILED function test:tick line 3: execute store: sign is gone"]);
});

it("tells a measurement hook when runTick starts and ends and when the state is committed", () => {
  const events: string[] = [];
  probeHooks.tick = {runStart: () => events.push("start"), runEnd: () => events.push("end"), committed: () => events.push("committed")};
  try {
    const {runtime, tick, commit, running} = start({}, undefined, undefined, undefined, () => events.push("finish"));
    commit.mockImplementation(() => events.push("commit"));
    tick(1);
    expect(events.splice(0)).toEqual(["start", "end", "finish", "commit", "committed"]);
    runtime.runQueuedChains = () => { throw Error("stop"); };
    tick(1);
    expect(events).toEqual(["start", "end"]);
    expect(running()).toBe(false);
  } finally { delete probeHooks.tick; }
});
