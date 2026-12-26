import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { paths } from "../packages/bridge/src/paths.ts";
import { CommandParser } from "../packages/core/src/index.ts";
import { FunctionComparer, type JavaCall } from "./command-fuzz-functions-compare.ts";
import { INIT, RESET, type FuzzProgram } from "./command-fuzz-functions-generate.ts";

const comparer = new FunctionComparer(new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), { textFormat: "snbt" }));
const program = (functions: Record<string, string[]>, commands: string[], extra: Partial<FuzzProgram> = {}): FuzzProgram => ({
  index: 0, kind: "control", ns: "fz0", holders: ["#a0"], tags: {}, commands, ...extra,
  functions: { [INIT]: ["data merge storage fz0:s {log:[]}"], [RESET]: ["data modify storage fz0:s log set value []", "scoreboard players set #a0 f 7"], ...functions },
});
const score = (value: number | undefined) => value === undefined ? "Can't get value of f for x; none is set" : `x has ${value} [f]`;
const java = (result: number | undefined, a: number, storage = "{log: []}", response = ""): JavaCall => ({
  response, result: score(result), success: score(result === undefined ? undefined : 1), scores: [score(a)], storage: `Storage fz0:s has the following contents: ${storage}`,
});

it("runs converted functions, tags and macros like the recorded Java", () => {
  const functions = { f0: ["scoreboard players set #a0 f 3", "return 5"], f1: ["$data modify storage fz0:s log append value $(v)", "$return $(v)"] };
  const commands = ["function fz0:f0", "function fz0:f1 {v:2}", "function #fz0:t0 {v:2}"];
  expect(comparer.compare(program(functions, commands, { tags: { t0: ["fz0:f0", "fz0:f1"] } }), [java(5, 3), java(2, 7, "{log: [2]}"), java(7, 3, "{log: [2]}")])).toEqual([]);
});

it("reports a difference once and continues from Java's state", () => {
  const functions = { f0: ["scoreboard players add #b f 1", "return 5"] };
  const found = comparer.compare(program(functions, ["function fz0:f0", "function fz0:f0"]), [java(6, 7, "{log: [], x: 1}"), java(5, 7, "{log: [], x: 1}")]);
  expect(found).toMatchObject([{ kind: "silent", step: 0, fields: { result: ["6", "5"], x: ["1:int", "なし"] } }]);
});

it("separates functions the converter already reports", () => {
  const functions = { f0: ["data modify storage fz0:s log append value 1", "$$(s) 1", "return 1"] };
  const found = comparer.compare(program(functions, ['function fz0:f0 {s:"x"}'], { kind: "macro" }), [java(0, 7)]);
  expect(found).toMatchObject([{ kind: "unsupported" }]);
});

it("does not take a failed macro for a command Java cannot read", () => {
  const response = "Running function fz0:f0Failed to instantiate function fz0:f0: While instantiating macro fz0:f0: Command 'return x' caused error: Expected integer at position 7: return <--[HERE]";
  const failed = { ...java(0, 7, "{log: []}", response), success: score(0) };
  expect(comparer.compare(program({ f0: ["$return $(s)"] }, ['function fz0:f0 {s:"x"}'], { kind: "macro" }), [failed])).toEqual([]);
});

it("advances the schedule one tick after each command and stops at the first difference", () => {
  const scheduled = program({ f0: ["scoreboard players set #a0 f 1"] }, ["schedule function fz0:f0 1t", "schedule function fz0:f0 1t"], { kind: "schedule" });
  const call = (tick: number, after: number): JavaCall => ({ ...java(tick + 1, 7), gametime: tick, ticked: java(undefined, after) });
  expect(comparer.compare(scheduled, [call(100, 1), call(101, 1)])).toEqual([]);
  expect(comparer.compare(scheduled, [call(100, 7), call(101, 1)])).toMatchObject([{ step: 0, fields: { "1 tick 後の #a0": ["7", "1"] } }]);
});
