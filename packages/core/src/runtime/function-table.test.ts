import { expect, it } from "vitest";
import type { CommandIR } from "../command/parser.ts";
import { serializeCommandIR } from "../command/ir-codec.ts";
import { RuntimeState, executeCommand } from "./command.ts";
import { loadDatapacks } from "./datapacks.ts";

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

it("reports an undecodable function as a failed call through the diagnostic", () => {
  const diagnostics: string[] = [];
  const state = new RuntimeState({diagnostic: (message: string) => { diagnostics.push(message); }} as unknown as ConstructorParameters<typeof RuntimeState>[0]);
  loadDatapacks(state, {schemaVersion: 1, packs: [{functions: {"x:bad": [line(call("x:b")), "{"]}, tags: {}}]});
  expect(executeCommand(state, call("x:bad"))).toMatchObject({success: false, error: expect.stringContaining("invalid function x:bad line 2")});
  expect(diagnostics).toEqual([expect.stringContaining("function x:bad: invalid function x:bad line 2")]);
  expect(() => state.functions.decodeAll()).toThrow("invalid function x:bad line 2");
});
