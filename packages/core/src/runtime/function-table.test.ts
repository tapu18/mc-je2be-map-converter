import { expect, it } from "vitest";
import type { CommandIR } from "../command/parser.ts";
import { serializeCommandIR } from "../command/ir-codec.ts";
import { RuntimeState, executeCommand } from "./command.ts";
import { loadDatapacks } from "./datapacks.ts";
import { lineJumps } from "./function-table.ts";

const call = (id: string): CommandIR => {
  const source = `function ${id}`;
  return {source, context: [], command: {name: "function", nodes: [
    {kind: "argument", name: "name", parser: "minecraft:function", start: 9, end: source.length, value: {kind: "resource", id, tag: false}},
  ]}};
};
const line = (ir: CommandIR) => serializeCommandIR({grammarVersion: "test", textFormat: "snbt", ir});

it("keeps lines encoded until a call needs them and decodes once (#774)", () => {
  const state = new RuntimeState();
  loadDatapacks(state, {schemaVersion: 1, packs: [{functions: {"x:a": [line(call("x:b"))], "x:b": [], "x:bad": ["{"]}, tags: {"minecraft:tick": {values: ["x:a", "x:bad"]}}}]});
  // An undecodable function is still a known function, like Java which only reads ids for tags.
  expect(state.functions.has("x:bad")).toBe(true);
  expect(state.functionTags.get("minecraft:tick")).toEqual(["x:a", "x:bad"]);
  // x:a runs (its callee is empty, so no result) without touching x:bad.
  expect(executeCommand(state, call("x:a"))).toEqual({success: false, error: "no result"});
  expect(state.functions.get("x:a")).toBe(state.functions.get("x:a"));
  expect(state.functions.get("x:a")![0]!.source).toBe("function x:b");
});

it("reports an undecodable function as a failed call to the host", () => {
  const diagnostics: string[] = [];
  const state = new RuntimeState({functionFailure: (id: string, line: number, error: string) => { diagnostics.push(`function ${id} ${line}: ${error}`); }} as unknown as ConstructorParameters<typeof RuntimeState>[0]);
  loadDatapacks(state, {schemaVersion: 1, packs: [{functions: {"x:bad": [line(call("x:b")), "{"]}, tags: {}}]});
  expect(executeCommand(state, call("x:bad"))).toMatchObject({success: false, error: expect.stringContaining("invalid function x:bad line 2")});
  expect(diagnostics).toEqual([expect.stringContaining("function x:bad 0: invalid function x:bad line 2")]);
  expect(() => state.functions.get("x:bad")).toThrow("invalid function x:bad line 2");
});

it("searches lines without decoding the ones the filter rejects (#936)", () => {
  const state = new RuntimeState();
  loadDatapacks(state, {schemaVersion: 1, packs: [{functions: {"x:a": [line(call("x:b")), "{", line(call("x:c"))], "x:d": [line(call("x:b"))]}, tags: {}}]});
  const search = (word: string) => [...state.functions.search(text => text.includes(word))].map(([id, ir]) => [id, ir.source]);
  // The broken line would throw if it were decoded.
  expect(search("x:b")).toEqual([["x:a", "function x:b"], ["x:d", "function x:b"]]);
  expect(() => search("")).toThrow("invalid function x:a line 2");
  // Decoded lines have no serialized form left to test.
  state.functions.get("x:d");
  expect(search("x:c")).toEqual([["x:a", "function x:c"], ["x:d", "function x:b"]]);
});

it("names failing lines by their place in the source file (#905)", () => {
  const numbers = [3, 4, 8, 9, 12];
  expect(lineJumps(numbers)).toEqual([[0, 3], [2, 8], [4, 12]]);
  expect(lineJumps([1, 2, 3])).toBeUndefined();
  const failures: unknown[] = [];
  const state = new RuntimeState({functionFailure: (...args: unknown[]) => { failures.push(args); }} as unknown as ConstructorParameters<typeof RuntimeState>[0]);
  const lines = numbers.map(() => line(call("x:missing")));
  const pack = {tags: {}, functions: {"x:gaps": lines, "x:plain": lines.slice(0, 1)}, functionLines: {"x:gaps": lineJumps(numbers)!}};
  loadDatapacks(state, {schemaVersion: 1, packs: [pack]});
  // The second call reads the decoded lines.
  for (let i = 0; i < 2; i++) {
    executeCommand(state, call("x:gaps"));
    expect(failures.splice(0)).toEqual(numbers.map(number => ["x:gaps", number, "unknown function", "function x:missing"]));
  }
  executeCommand(state, call("x:plain"));
  expect(failures.splice(0)).toEqual([["x:plain", 1, "unknown function", "function x:missing"]]);
  // A pack above replaces the function together with its line numbers.
  loadDatapacks(state, {schemaVersion: 1, packs: [pack, {tags: {}, functions: {"x:gaps": lines.slice(0, 1)}}]});
  executeCommand(state, call("x:gaps"));
  expect(failures).toEqual([["x:gaps", 1, "unknown function", "function x:missing"]]);
});

it("tells the host each function that starts, including callees and functions that fail to decode (#1300)", () => {
  const started: string[] = [];
  const state = new RuntimeState({functionStarted: (id: string) => { started.push(id); }} as unknown as ConstructorParameters<typeof RuntimeState>[0]);
  loadDatapacks(state, {schemaVersion: 1, packs: [{functions: {"x:a": [line(call("x:b")), line(call("x:bad"))], "x:b": [], "x:bad": ["{"]}, tags: {}}]});
  executeCommand(state, call("x:a"));
  expect(started).toEqual(["x:a", "x:b", "x:bad"]);
});
