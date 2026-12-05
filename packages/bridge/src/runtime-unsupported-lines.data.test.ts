import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, executeCommand, RuntimeState, toCommandIR, type CommandTreeNode, type ExecutionHost, type FunctionLine } from "@je2be/core";
import { paths } from "./paths.ts";

// #679: a host may continue after unsupported function lines instead of stopping the whole call.
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
function parse(line: string) {
  const parsed = parser.parse(line);
  if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
  return toCommandIR(line, parsed.nodes);
}

const entityNbt = "data get entity @s foo";
const executeStep = "execute on attacker run scoreboard players add #attacker t 1";

function setup(reported?: {error: string; source: string; origin: FunctionLine}[]) {
  const state = new RuntimeState();
  state.scores.addObjective("t");
  const host: ExecutionHost = {entities: () => [], readBlock: () => undefined};
  if (reported) host.unsupportedLine = (error, source, origin) => { reported.push({error, source, origin}); };
  state.host = host;
  state.functions.set("test:a", [
    parse("scoreboard players add #a t 1"),
    parse(entityNbt),
    parse("scoreboard players set #stored t 5"),
    parse(`execute store success score #stored t run ${entityNbt}`),
    parse("function test:inner"),
    parse("scoreboard players add #a2 t 1"),
  ]);
  state.functions.set("test:inner", [parse(executeStep), parse("scoreboard players add #inner t 1")]);
  state.functions.set("test:b", [parse("scoreboard players add #b t 1")]);
  state.functionTags.set("test:tag", ["test:a", "test:b"]);
  return state;
}

it("stops the function, its callers and the tag at the first unsupported line by default", () => {
  const state = setup();
  expect(executeCommand(state, parse("function #test:tag"))).toMatchObject({success: false, error: expect.stringMatching(/^unsupported entity NBT/)});
  expect(state.scores.get("#a", "t")).toBe(1);
  expect(state.scores.get("#stored", "t")).toBeUndefined();
  expect(state.scores.get("#b", "t")).toBeUndefined();
});

it("fails only the unsupported lines when the host continues, reporting each with its function line", () => {
  const reported: {error: string; source: string; origin: FunctionLine}[] = [];
  const state = setup(reported);
  // Neither function returned, so the tag reports no result, as in Java.
  expect(executeCommand(state, parse("function #test:tag"))).toEqual({success: false, error: "no result"});
  expect(["#a", "#stored", "#inner", "#a2", "#b"].map(holder => state.scores.get(holder, "t"))).toEqual([1, 0, 1, 1, 1]);
  expect(reported.map(({source, origin}) => [source, origin])).toEqual([
    [entityNbt, {function: "test:a", line: 2}],
    [`execute store success score #stored t run ${entityNbt}`, {function: "test:a", line: 4}],
    [executeStep, {function: "test:inner", line: 1}],
  ]);
  expect(reported.map(({error}) => error)).toEqual([
    expect.stringMatching(/^unsupported entity NBT/), expect.stringMatching(/^unsupported entity NBT/), "unsupported execute step",
  ]);
});

it("returns a failure without the unsupported prefix from `return run` of an unsupported line", () => {
  const reported: {error: string; source: string; origin: FunctionLine}[] = [];
  const state = setup(reported);
  state.functions.set("test:r", [parse(`return run ${entityNbt}`), parse("scoreboard players add #unreached t 1")]);
  const result = executeCommand(state, parse("function test:r"));
  expect(result).toMatchObject({success: false, error: expect.stringMatching(/^skipped: unsupported entity NBT/)});
  expect(state.scores.get("#unreached", "t")).toBeUndefined();
  expect(reported).toHaveLength(1);
});
