import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, compileMacroTemplate, executeCommand, nbtToPlain, RuntimeState, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { paths } from "./paths.ts";

it.each([
  ["storage-forms", "26.3", "snbt"], ["storage-arrays", "26.3", "snbt"], ["storage-filter-paths", "26.3", "snbt"],
  ["snbt-unsigned", "26.3", "snbt"],
  // Java before 1.21.5 reads the numbers that 26.3 rejects as strings (#1539).
  ["snbt-number-syntax", "26.3", "snbt"], ["snbt-number-syntax", "1.21.4", "json"],
] as const)("executes %s and matches the values, command results and success flags of Java %s", (name, version, textFormat) => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat});
  const scenario = JSON.parse(readFileSync(new URL(`../../../scenarios/datapack/${name}.json`, import.meta.url), "utf8"));
  const expected = JSON.parse(readFileSync(new URL(`../../../scenarios/datapack/${name}.java${version === "26.3" ? "" : `.${version}`}.json`, import.meta.url), "utf8"));
  const state = new RuntimeState();
  const parse = (line: string) => {
    if (line.startsWith("$")) {
      const compiled = compileMacroTemplate(parser, line, version);
      if (!compiled.ok) throw new Error(`${line}: ${compiled.reason}`);
      return compiled.ir;
    }
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    return toCommandIR(line, parsed.nodes);
  };
  for (const [id, lines] of Object.entries(scenario.datapack.functions) as [string, string[]][]) state.functions.set(id, lines.map(parse));
  for (const line of [...scenario.setup, ...scenario.actions.map((a: {run: string}) => a.run)]) executeCommand(state, parse(line));
  for (const id of scenario.observe.storage) expect(nbtToPlain(state.storage.get(id)), id).toEqual(expected.state.storage[id]);
  for (const [objective, scores] of Object.entries((expected.state.scores ?? {}) as Record<string, Record<string, number>>)) {
    expect(Object.fromEntries(Object.keys(scores).map(holder => [holder, state.scores.get(holder, objective)])), objective).toEqual(scores);
  }
});

// The other targets keep what they had when one in the middle fails the command (#1536).
it("stops data modify at the first target that does not fit, as Java recorded in storage-stop-midway", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const scenario = JSON.parse(readFileSync(new URL("../../../scenarios/datapack/storage-stop-midway.json", import.meta.url), "utf8"));
  const expected = JSON.parse(readFileSync(new URL("../../../scenarios/datapack/storage-stop-midway.java.json", import.meta.url), "utf8"));
  const state = new RuntimeState();
  for (const line of [...scenario.setup, ...scenario.datapack.functions["t:probe"]] as string[]) {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    executeCommand(state, toCommandIR(line, parsed.nodes));
  }
  expect(nbtToPlain(state.storage.get("t:c"))).toEqual(expected.state.storage["t:c"]);
  const scores = Object.fromEntries(Object.keys(expected.state.scores.t).map(holder => [holder, state.scores.get(holder, "t")]));
  expect(scores).toEqual(expected.state.scores.t);
});

it("executes storage-paths actions through CommandIR and matches Java's recorded state", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const scenario = JSON.parse(readFileSync(new URL("../../../scenarios/datapack/storage-paths.json", import.meta.url), "utf8"));
  const expected = JSON.parse(readFileSync(new URL("../../../scenarios/datapack/storage-paths.java.json", import.meta.url), "utf8"));
  const state = new RuntimeState();
  const lines: string[] = [...scenario.setup, ...scenario.actions.map((a: {run: string}) => a.run)];
  for (const line of lines) {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    expect(executeCommand(state, toCommandIR(line, parsed.nodes)), line).toMatchObject({success: true});
  }
  expect(nbtToPlain(state.storage.get("m2:probe"))).toEqual(expected.state.storage["m2:probe"]);
});

it("validates execute chains before modifying storage", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const state = new RuntimeState();
  const source = "execute if data storage m2:probe absent as @s run data modify storage m2:probe x set value 1";
  const parsed = parser.parse(source);
  if (!parsed.ok) throw new Error(parsed.error.message);
  expect(executeCommand(state, toCommandIR(source, parsed.nodes))).toEqual({success: false, error: "unsupported execute step"});
  expect(state.storage.values.size).toBe(0);
});

it("stores results and success for chained storage operations and failed conditions", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const state = new RuntimeState();
  const run = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(parsed.error.message);
    return executeCommand(state, toCommandIR(line, parsed.nodes));
  };
  expect(run("execute store result storage test:chain result int 1 store success storage test:chain success int 1 run data modify storage test:chain value set value 5")).toMatchObject({success: true});
  expect(run("execute store success storage test:chain failed int 1 if data storage test:chain absent run data remove storage test:chain value")).toMatchObject({success: false});
  // Java 26.3 does not call the store when a condition before `run` fails (scenarios/datapack/execute-conditions.java.json: data_run_fail_success).
  expect(nbtToPlain(state.storage.get("test:chain"))).toEqual({value: 5, result: 1, success: 1});
  expect(run("execute store result storage test:count n int 1 store success storage test:count ok int 1 if data storage test:chain {value:5}")).toMatchObject({success: true, result: 1});
  expect(run("execute store result storage test:count missing int 1 if data storage test:chain absent")).toMatchObject({success: false});
  expect(run("execute store result storage test:count unless int 1 unless data storage test:chain absent")).toMatchObject({success: true, result: 1});
  expect(nbtToPlain(state.storage.get("test:count"))).toEqual({n: 1, ok: 1, missing: 0, unless: 1});
});

it("stores score results and evaluates score ranges", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const state = new RuntimeState();
  const run = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(parsed.error.message);
    return executeCommand(state, toCommandIR(line, parsed.nodes));
  };
  expect(run("scoreboard objectives add result dummy").success).toBe(true);
  expect(run("execute store result score #value result store success score #success result run scoreboard players set #source result 7").success).toBe(true);
  expect(run("execute if score #value result matches 7..8 run scoreboard players set #matched result 1").success).toBe(true);
  expect(run("execute unless score #value result matches 7 run scoreboard players set #matched result 2").success).toBe(false);
  expect(run("execute if score #value result > #success result run scoreboard players set #comparison result 1").success).toBe(true);
  expect(run("execute unless score #missing result = #value result run scoreboard players set #missing_check result 1").success).toBe(true);
  expect(state.scores.get("#value", "result")).toBe(7);
  expect(state.scores.get("#success", "result")).toBe(1);
  expect(state.scores.get("#matched", "result")).toBe(1);
  expect(state.scores.get("#comparison", "result")).toBe(1);
  expect(state.scores.get("#missing_check", "result")).toBe(1);
});

it("merges compound storage values recursively", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const state = new RuntimeState();
  const run = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(parsed.error.message);
    return executeCommand(state, toCommandIR(line, parsed.nodes));
  };
  expect(run("data merge storage test:paths {a:{x:1,y:2}}")).toMatchObject({success: true});
  expect(run("data merge storage test:paths {a:{x:3}}")).toMatchObject({success: true});
  expect(nbtToPlain(state.storage.get("test:paths"))).toEqual({a: {x: 3, y: 2}});
  expect(run("data merge storage test:paths {a:{x:3}}")).toMatchObject({success: false});
  expect(run("data modify storage test:paths b.list append value 3")).toMatchObject({success: true});
  expect(run("data modify storage test:paths b.object merge value {x:1}")).toMatchObject({success: true});
  expect(nbtToPlain(state.storage.get("test:paths"))).toEqual({a: {x: 3, y: 2}, b: {list: [3], object: {x: 1}}});
  expect(run('data modify storage test:paths source set value "abcdef"')).toMatchObject({success: true});
  expect(run('data modify storage test:paths dest set string storage test:paths source 1 -1')).toMatchObject({success: true});
  expect(nbtToPlain(state.storage.get("test:paths"))).toMatchObject({dest: "bcde"});
});

it("bounds nested calls, instructions and branches without running later commands", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const parse = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(parsed.error.message);
    return toCommandIR(line, parsed.nodes);
  };
  const state = new RuntimeState();
  state.functions.set("test:loop", [parse("function test:loop")]);
  // Plain calls continue the caller's branch (#681): only the depth stops the recursion, at the line that made the call.
  expect(executeCommand(state, parse("function test:loop"), {instructions: 1000, depth: 200, branches: 1000})).toEqual({success: false, error: "depth budget exceeded",
    budget: {limit: "depth", origin: {function: "test:loop", line: 1}, source: "function test:loop", instructions: 202, branches: 0, depth: 201}});
  state.functions.set("test:wide", [parse("data merge storage test:budget {first:1}"), parse("data merge storage test:budget {later:1}")]);
  expect(executeCommand(state, parse("function test:wide"), {instructions: 2, depth: 10, branches: 10})).toEqual({success: false, error: "instruction budget exceeded",
    budget: {limit: "instructions", origin: {function: "test:wide", line: 2}, source: "data merge storage test:budget {later:1}", instructions: 3, branches: 0, depth: 1}});
  expect(nbtToPlain(state.storage.get("test:budget"))).toEqual({first: 1});
  state.functionTags.set("test:many", ["test:wide", "test:wide"]);
  // A tag charges one branch per function; the second exceeds the budget in the line that expanded the tag.
  expect(executeCommand(state, parse("function #test:many"), {instructions: 100, depth: 10, branches: 1})).toEqual({success: false, error: "branch budget exceeded",
    budget: {limit: "branches", source: "function #test:many", instructions: 3, branches: 2, depth: 0}});
  expect(executeCommand(state, parse("execute if function test:loop run return 1"), {instructions: 1000, depth: 10, branches: 1000})).toMatchObject({success: false, error: "depth budget exceeded",
    budget: {limit: "depth", origin: {function: "test:loop", line: 1}, depth: 11}});
});
