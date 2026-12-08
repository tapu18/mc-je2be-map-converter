import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, executeCommand, RuntimeState, toCommandIR, type Block, type CommandTreeNode, type ExecutionHost } from "@je2be/core";
import { paths } from "./paths.ts";

// #648 reuses each line's compiled execute modifiers and terminal route. These pin what must still be read per execution.
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
function parse(line: string) {
  const parsed = parser.parse(line);
  if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
  return toCommandIR(line, parsed.nodes);
}
const block = (id: string): Block => ({kind: "block", id, tag: false, states: {}});

function host(id: string, native?: {enabled: () => boolean; calls: string[]}): ExecutionHost {
  const base: ExecutionHost = {entities: () => [], readBlock: () => block(id)};
  if (!native) return base;
  // A live getter, like the runtime host's, which is on only while a command-block chain runs.
  return Object.defineProperties(base, {
    nativeBlockConditions: {get: native.enabled},
    hasNativeBlockCondition: {value: () => true},
    runNative: {value: ((_command, _context, source) => { native.calls.push(source); return {success: true, result: 1}; }) satisfies ExecutionHost["runNative"]},
  });
}

it("evaluates one parsed line against the host of each execution", () => {
  const state = new RuntimeState();
  const line = parse("execute if block 0 0 0 minecraft:stone run scoreboard players add #hits t 1");
  state.scores.addObjective("t");
  state.host = host("minecraft:stone");
  expect(executeCommand(state, line)).toEqual({success: true, result: 1});
  state.host = host("minecraft:dirt");
  expect(executeCommand(state, line)).toEqual({success: false, error: "condition failed"});
  state.host = host("minecraft:stone");
  expect(executeCommand(state, line)).toEqual({success: true, result: 2});
  expect(state.scores.get("#hits", "t")).toBe(2);
});

it("follows a host's native block condition mode when it changes between executions", () => {
  const state = new RuntimeState();
  const line = parse("execute if block 0 0 0 minecraft:stone run scoreboard players add #hits t 1");
  state.scores.addObjective("t");
  let enabled = false;
  const native = {enabled: () => enabled, calls: [] as string[]};
  state.host = host("minecraft:dirt", native);
  expect(executeCommand(state, line)).toEqual({success: false, error: "condition failed"});
  enabled = true;
  // Chains delegate the block query to BE, which reports a match here.
  expect(executeCommand(state, line)).toEqual({success: true, result: 1});
  expect(native.calls).toEqual(["execute if block 0 0 0 minecraft:stone"]);
  enabled = false;
  expect(executeCommand(state, line)).toEqual({success: false, error: "condition failed"});
  expect(native.calls).toHaveLength(1);
});

it("keeps budgets, returns and per-line results for lines evaluated without a frame", () => {
  const state = new RuntimeState();
  state.scores.addObjective("t");
  state.functions.set("test:f", [
    parse("scoreboard players add #a t 1"),
    parse("scoreboard players add #a t 1"),
    parse("return run scoreboard players get #a t"),
    parse("scoreboard players add #a t 100"),
  ]);
  const call = parse("function test:f");
  expect(executeCommand(state, call)).toEqual({success: true, result: 2});
  expect(executeCommand(state, call)).toEqual({success: true, result: 4});
  expect(executeCommand(state, call, {instructions: 3, depth: 128, branches: 10000})).toEqual({success: false, error: "instruction budget exceeded",
    budget: {limit: "instructions", origin: {function: "test:f", line: 3}, source: "return run scoreboard players get #a t", instructions: 4, branches: 0, depth: 1}});
  // The two lines run before the budget stopped the third keep their effects, as before.
  expect(state.scores.get("#a", "t")).toBe(6);
  expect(executeCommand(state, parse("scoreboard players add #a t 1"))).toEqual({success: true, result: 7});
  expect(executeCommand(state, parse("scoreboard players add #a missing 1"))).toMatchObject({success: false});
});
