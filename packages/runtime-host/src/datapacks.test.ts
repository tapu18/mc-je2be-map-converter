import { expect, it } from "vitest";
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { loadDatapacks } from "../../core/src/runtime/datapacks.ts";

it("resolves ordered overrides, nested tags and optional references", () => {
  const state = new RuntimeState();
  loadDatapacks(state, {schemaVersion: 1, packs: [
    {functions: {"demo:a": [], "demo:b": []}, tags: {"demo:nested": {values: ["demo:a"]}, "minecraft:tick": {values: ["demo:b"]}}},
    {functions: {}, tags: {"minecraft:tick": {replace: true, values: ["#demo:nested", {id: "demo:missing", required: false}, "demo:b", "demo:a"]}}},
  ]});
  expect(state.functionTags.get("minecraft:tick")).toEqual(["demo:a", "demo:b"]);
});

// Java 26.3 and 1.20.4 drop only the tags that name an unloaded function, and the tags that name those tags
// (packages/bridge/src/function-tag-missing.java.json, #630).
it("skips tags with missing required references and keeps the others", () => {
  const state = new RuntimeState();
  const result = loadDatapacks(state, {schemaVersion: 1, packs: [{functions: {"x:a": [], "x:b": []}, tags: {
    "minecraft:load": {values: ["x:a", "x:missing"]},
    "x:clean": {values: ["x:b"]},
    "x:nested": {values: ["#minecraft:load", "x:b"]},
    "x:optional": {values: ["x:a", {id: "x:missing", required: false}, {id: "#x:none", required: false}]},
    "x:tag": {values: ["#x:none"]},
  }}]});
  expect(result.skippedTags).toEqual([
    {id: "minecraft:load", missing: ["x:missing"]},
    {id: "x:nested", missing: ["#minecraft:load"]},
    {id: "x:tag", missing: ["#x:none"]},
  ]);
  expect([...state.functionTags]).toEqual([["x:clean", ["x:b"]], ["x:optional", ["x:a"]]]);
  expect([...state.functions.keys()]).toEqual(["x:a", "x:b"]);
});

it("rejects cycles", () => {
  expect(() => loadDatapacks(new RuntimeState(), {schemaVersion: 1, packs: [{functions: {}, tags: {"x:t": {values: ["#x:t"]}}}]})).toThrow("cyclic");
});
