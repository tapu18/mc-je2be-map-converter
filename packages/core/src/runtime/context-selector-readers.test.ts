import { expect, it } from "vitest";
import { RuntimeState } from "./command.ts";
import { defaultExecutionContext, entityTarget, selectRuntimeEntities, type RuntimeEntity } from "./context.ts";
import { loadDatapacks } from "./datapacks.ts";
import { killRuntime } from "../features/entity/kill.ts";

const base: RuntimeEntity = {id: "candidate", type: "minecraft:player", tags: [], position: [0, 0, 0],
  rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 1};

it("fails when an eligible player's level is unavailable and excludes non-players without reading a level", () => {
  let candidate = base;
  const state = new RuntimeState({entities: () => [candidate], readBlock: () => undefined});
  const target = entityTarget({kind: "selector", selector: {variable: "e", arguments: [
    {negated: false, key: "level", value: {kind: "range", range: {min: 0}}},
  ]}})!;
  expect(selectRuntimeEntities(state, defaultExecutionContext(), target)).toEqual({
    success: false, error: "unsupported entity selection: player experience level unavailable",
  });
  candidate = {...base, type: "minecraft:marker"};
  expect(selectRuntimeEntities(state, defaultExecutionContext(), target)).toEqual([]);
});

it("distinguishes an absent entity type tag from unavailable tag data, including older bundles", () => {
  const state = new RuntimeState({entities: () => [base], readBlock: () => undefined});
  const target = entityTarget({kind: "selector", selector: {variable: "e", arguments: [
    {negated: true, key: "type", value: {kind: "resource", id: "probe:absent", tag: true}},
  ]}})!;
  loadDatapacks(state, {schemaVersion: 1, packs: [], registryTags: {entity_type: {tags: {}}}});
  expect(selectRuntimeEntities(state, defaultExecutionContext(), target)).toEqual([base]);
  loadDatapacks(state, {schemaVersion: 1, packs: []});
  expect(selectRuntimeEntities(state, defaultExecutionContext(), target)).toEqual({
    success: false, error: "unsupported entity selection: entity type tags unavailable",
  });
});

it("uses a Java type tag for a Bedrock alias only when all possible Java types agree", () => {
  const boat = {...base, type: "minecraft:boat"};
  const state = new RuntimeState({entities: () => [boat], readBlock: () => undefined});
  const oak = "minecraft:oak_boat", spruce = "minecraft:spruce_boat";
  loadDatapacks(state, {schemaVersion: 1, packs: [], registryTags: {entity_type: {
    tags: {"minecraft:boat": [oak, spruce], "probe:oak": [oak]},
    aliases: {"minecraft:boat": [oak, spruce]},
  }}});
  const select = (id: string, negated = false) => selectRuntimeEntities(state, defaultExecutionContext(), entityTarget({
    kind: "selector", selector: {variable: "e", arguments: [{negated, key: "type", value: {kind: "resource", id, tag: true}}]},
  })!);
  expect(select("minecraft:boat")).toEqual([boat]);
  expect(select("minecraft:boat", true)).toEqual([]);
  expect(select("probe:oak")).toEqual({success: false, error: "unsupported entity selection: Java entity type unavailable for minecraft:boat"});
});

it("routes kill with a type tag through runtime selection", () => {
  const marker = {...base, id: "marker", type: "minecraft:marker"};
  const killed: string[] = [];
  const state = new RuntimeState({entities: () => [base, marker], readBlock: () => undefined,
    killEntity: id => { killed.push(id); return {success: true, result: 1}; }});
  loadDatapacks(state, {schemaVersion: 1, packs: [], registryTags: {entity_type: {tags: {"probe:markers": [marker.type]}}}});
  const source = "kill @e[type=#probe:markers]";
  const target = entityTarget({kind: "selector", selector: {variable: "e", arguments: [
    {negated: false, key: "type", value: {kind: "resource", id: "probe:markers", tag: true}},
  ]}})!;
  const ir = {source, context: [], command: {name: "kill", nodes: [
    {kind: "argument" as const, name: "targets", start: 5, end: source.length, value: target},
  ]}};
  expect(killRuntime.assess({status: "parsed", ir}).status).toBe("runtime");
  expect(killRuntime.execute(state, ir, defaultExecutionContext())).toEqual({success: true, result: 1});
  expect(killed).toEqual(["marker"]);
});
