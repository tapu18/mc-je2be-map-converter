import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, executeCommand, RuntimeState, toCommandIR, type Block, type CommandTreeNode, type ExecutionHost, type RuntimeEntity } from "@je2be/core";
import { paths } from "./paths.ts";

// #681: a branch is charged once per context a fan-out creates, not once per step the branch passes through.
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
function parse(line: string) {
  const parsed = parser.parse(line);
  if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
  return toCommandIR(line, parsed.nodes);
}
const stone: Block = {kind: "block", id: "minecraft:stone", tag: false, states: {}};

function world(count: number, tags = ["m"]): ExecutionHost {
  const entities: RuntimeEntity[] = Array.from({length: count}, (_, i) => ({
    id: `e${i}`, type: "minecraft:armor_stand", tags, position: [i, 1, 0], rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 1,
  }));
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  return {entities: () => entities, entityById: id => byId.get(id), readBlock: () => stone};
}

function runtime(count: number) {
  const state = new RuntimeState(world(count));
  state.scores.addObjective("t");
  return state;
}

const line = "execute as @e[tag=m] at @s if block ~ ~-1 ~ minecraft:stone run scoreboard players add #n t 1";
const budget = (branches: number) => ({instructions: 100000, depth: 128, branches});

it("charges `as @e` once per entity and nothing for `at @s` or a condition", () => {
  // Before #681 the same line charged 3 branches per entity (as, at and if): 150 for 50 entities.
  const state = runtime(50);
  expect(executeCommand(state, parse(line), budget(50))).toMatchObject({success: true});
  expect(state.scores.get("#n", "t")).toBe(50);
  expect(executeCommand(state, parse(line), budget(49))).toEqual({success: false, error: "branch budget exceeded",
    budget: {limit: "branches", source: line, instructions: 1, branches: 50, depth: 0}});
  // A failed condition still costs only the entity's branch.
  expect(executeCommand(state, parse(line.replace("if block", "unless block")), budget(50))).toMatchObject({success: false, error: "condition failed"});
});

it("charges each nested fan-out and each function of a tag, but not a plain call", () => {
  const state = runtime(3);
  const total = () => state.scores.get("#n", "t");
  expect(executeCommand(state, parse("execute as @e[tag=m] at @e[tag=m] run scoreboard players add #n t 1"), budget(12))).toMatchObject({success: true});
  expect(total()).toBe(9);
  expect(executeCommand(state, parse("execute as @e[tag=m] at @e[tag=m] run scoreboard players add #n t 1"), budget(11))).toMatchObject({error: "branch budget exceeded", budget: {branches: 12}});
  state.functions.set("test:one", [parse("scoreboard players add #n t 1")]);
  state.functionTags.set("test:both", ["test:one", "test:one"]);
  expect(executeCommand(state, parse("execute as @e[tag=m] run function test:one"), budget(3))).not.toHaveProperty("budget");
  expect(total()).toBe(12);
  expect(executeCommand(state, parse("execute as @e[tag=m] run function #test:both"), budget(9))).not.toHaveProperty("budget");
  expect(total()).toBe(18);
  expect(executeCommand(state, parse("execute as @e[tag=m] run function #test:both"), budget(8))).toMatchObject({error: "branch budget exceeded", budget: {branches: 9}});
});

it("names the function line whose fan-out exceeded the budget", () => {
  const state = runtime(50);
  state.functions.set("test:tick", [parse("scoreboard players add #n t 1"), parse(line)]);
  state.functionTags.set("minecraft:tick", ["test:tick"]);
  expect(executeCommand(state, parse("function #minecraft:tick"), budget(40))).toEqual({success: false, error: "branch budget exceeded",
    budget: {limit: "branches", origin: {function: "test:tick", line: 2}, source: line, instructions: 3, branches: 41, depth: 1}});
});

it("stops between the branches of one line once the deadline passes (#1364)", () => {
  // Creating the branches is quick; what each one runs is slow: 1 ms per score or block read.
  for (const [slow, source] of [["score", line], ["block", line.replace("run scoreboard", "if block ~ ~ ~ minecraft:stone run scoreboard")]] as const) {
    const state = runtime(100);
    let elapsed = 0;
    const {scores, host} = state;
    const change = scores.change.bind(scores), readBlock = host!.readBlock!;
    if (slow === "score") scores.change = (...args) => { elapsed++; return change(...args); };
    else host!.readBlock = (...args) => { elapsed++; return readBlock(...args); };
    expect(executeCommand(state, parse(source), undefined, undefined, undefined, false, () => elapsed >= 10)).toMatchObject({
      error: "time budget exceeded", budget: {limit: "time", source, instructions: 1, branches: 100}});
    expect(elapsed).toBe(10);
  }
});
