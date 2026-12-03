import { expect, it } from "vitest";
import { defaultExecutionContext, selectEntities, type ExecutionHost } from "./context.ts";
import { PredicateState, predicateProblems, readPredicate } from "./predicates.ts";
import { RuntimeState } from "./command.ts";
import { loadDatapacks } from "./datapacks.ts";

const context = defaultExecutionContext();
const yes = {condition: "minecraft:random_chance", chance: 1};
const reference = (name: string) => ({condition: "minecraft:reference", name});

it("keeps unsupported fields and missing/cyclic references as errors under every logical operator", () => {
  for (const invalid of [
    {condition: "minecraft:weather_check", raining: true},
    {condition: "minecraft:entity_properties", entity: "attacker", predicate: {}},
    {condition: "minecraft:entity_properties", entity: "this", predicate: {equipment: {}}},
    {condition: "minecraft:entity_properties", entity: "this", predicate: {nbt: '{Health:1f}'}},
    {condition: "minecraft:location_check", predicate: {biomes: "minecraft:plains"}},
    {condition: "minecraft:random_chance", chance: {type: "minecraft:uniform", min: 0, max: 1}},
    null,
  ]) {
    const unsupported = readPredicate(invalid);
    expect(predicateProblems(unsupported).length).toBeGreaterThan(0);
    for (const wrapped of [invalid, {condition: "minecraft:inverted", term: invalid},
      {condition: "minecraft:any_of", terms: [yes, invalid]}]) {
      const state = new PredicateState();
      state.definitions.set("test:p", readPredicate(wrapped));
      expect(typeof state.evaluate("test:p", context)).toBe("string");
    }
  }
  const state = new PredicateState();
  state.definitions.set("test:a", readPredicate(reference("test:b")));
  expect(state.evaluate("test:a", context)).toContain("missing predicate test:b");
  state.definitions.set("test:b", readPredicate(reference("test:a")));
  expect(state.evaluate("test:a", context)).toContain("cyclic predicate");
});

it("preserves overrides through JSON and clears definitions on reload, including unsupported overrides", () => {
  const state = new RuntimeState();
  const pack = (predicates: Record<string, ReturnType<typeof readPredicate>>) => ({functions: {}, tags: {}, predicates});
  const data = {schemaVersion: 1 as const, packs: [pack({"test:p": readPredicate(yes)}), pack({"test:p": readPredicate(null)})]};
  loadDatapacks(state, JSON.parse(JSON.stringify(data)));
  expect(typeof state.predicates.evaluate("test:p", context)).toBe("string");
  loadDatapacks(state, {schemaVersion: 1, packs: []});
  expect(state.predicates.definitions.size).toBe(0);
  const nbt = readPredicate({condition: "minecraft:entity_properties", entity: "this", predicate: {nbt: '{OnGround:1b}'}});
  expect(JSON.parse(JSON.stringify(nbt))).toEqual(nbt);
});

it("evaluates selector predicates before sort/limit and uses each candidate's origin", () => {
  const entities = [0, 1, 2].map(x => ({id: String(x), type: "minecraft:cow", tags: [], position: [x, 0, 0] as [number, number, number],
    dimension: context.dimension, eyeHeight: 1, rotation: [0, 0] as [number, number]}));
  const host: ExecutionHost = {entities: () => entities, readBlock: () => undefined};
  const state = new PredicateState();
  state.definitions.set("test:p", readPredicate({condition: "minecraft:all_of", terms: [
    {condition: "minecraft:entity_properties", entity: "this", predicate: {distance: {absolute: 0}}},
    {condition: "minecraft:location_check", predicate: {position: {x: {min: 1}}}},
  ]}));
  for (const negated of [false, true]) {
    const selected = selectEntities(host, {...context, position: [10, 0, 0]}, {kind: "selector", selector: {variable: "e", arguments: [
      {key: "predicate", value: {kind: "resource", id: "test:p", tag: false}, negated},
      {key: "limit", value: {kind: "number", value: 1}, negated: false},
    ]}}, undefined, undefined, false, state);
    expect(Array.isArray(selected) && selected.map(e => e.id)).toEqual([negated ? "0" : "1"]);
  }
});

it("distinguishes an empty block ID set from an omitted block constraint", () => {
  const state = new PredicateState();
  const host: ExecutionHost = {entities: () => [], readBlock: () => ({kind: "block", id: "minecraft:stone", states: {}, tag: false})};
  for (const [name, block] of Object.entries({empty: {blocks: []}, any: {}})) {
    state.definitions.set(name, readPredicate({condition: "minecraft:location_check", predicate: {block}}));
  }
  expect(state.evaluate("empty", context, host)).toBe(false);
  expect(state.evaluate("any", context, host)).toBe(true);
});
