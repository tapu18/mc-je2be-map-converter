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

it("rejects equipment, effects and entity_scores forms it cannot evaluate, naming the part (#582)", () => {
  const entity = (predicate: object, version?: string) => predicateProblems(readPredicate({condition: "minecraft:entity_properties", entity: "this", predicate}, undefined, version));
  const hand = (item: object, version?: string) => entity({equipment: {mainhand: item}}, version);
  expect(hand({items: "#minecraft:swords"})).toEqual(["equipment: unsupported resource ID or tag"]);
  expect(hand({components: {"minecraft:enchantments": {}}})).toEqual(["equipment: unsupported component minecraft:enchantments"]);
  expect(hand({components: {custom_model_data: 1}})).toEqual(["equipment: expected object"]);
  expect(hand({predicates: {damage: {durability: {min: 1}}}})).toEqual(["equipment: unsupported damage predicate field durability"]);
  // SNBT states number types; JSON does not.
  expect(hand({predicates: {custom_data: {n: 1}}})[0]).toContain("equipment: unsupported JSON number");
  expect(hand({predicates: {custom_data: "{n:1}"}})).toEqual([]);
  expect(entity({equipment: {saddle: {}}})).toEqual(["equipment: unsupported slot saddle"]);
  // Item nbt exists up to 1.20.4, components from 1.20.5.
  expect(hand({nbt: "{a:1b}"})).toEqual(["equipment: unsupported item field nbt"]);
  expect(hand({nbt: "{a:1b}"}, "1.20.4")).toEqual([]);
  expect(hand({nbt: "{display:{Name:'x'}}"}, "1.20.4")).toEqual(["equipment: unsupported legacy item NBT display"]);
  expect(hand({nbt: "{CustomModelData:1,a:1b}"}, "1.20.4")).toEqual(["equipment: unsupported legacy item NBT CustomModelData"]);
  expect(hand({predicates: {custom_data: "{a:1b}"}}, "1.20.4")).toEqual(["equipment: unsupported item field predicates"]);
  expect(entity({effects: {"minecraft:glowing": {}}})).toEqual(["effects: no Bedrock effect for minecraft:glowing"]);
  expect(entity({effects: {"minecraft:speed": {ambient: true}}})).toEqual(["effects: unsupported effect field ambient"]);
  const scores = (range: unknown) => predicateProblems(readPredicate({condition: "entity_scores", entity: "this", scores: {a: range}}));
  expect(scores({min: {type: "minecraft:uniform", min: 0, max: 1}})).toEqual(["entity_scores: unsupported score limit provider minecraft:uniform"]);
  expect(scores({min: {type: "score", target: {type: "context", target: "attacker"}, score: "b"}})).toEqual(["entity_scores: unsupported score provider target"]);
});

it("reports unreadable equipment and effects as errors instead of a non-match (#582)", () => {
  const cow = {id: "cow", type: "minecraft:cow", tags: [], position: [0, 0, 0] as [number, number, number], dimension: context.dimension, eyeHeight: 1, rotation: [0, 0] as [number, number]};
  const evaluate = (predicate: object, members: Partial<ExecutionHost>) => {
    const state = new PredicateState();
    state.definitions.set("test:p", readPredicate({condition: "inverted", term: {condition: "entity_properties", entity: "this", predicate}}));
    return state.evaluate("test:p", {...context, executor: "cow"}, {entities: () => [cow], readBlock: () => undefined, ...members});
  };
  const counted = {equipment: {mainhand: {items: "minecraft:stick", count: 1}}}, data = {equipment: {mainhand: {predicates: {custom_data: "{a:1b}"}}}};
  expect(evaluate(counted, {})).toBe("host cannot read entity equipment");
  expect(evaluate(counted, {readEntityEquipment: () => ({error: "gone"})})).toBe("gone");
  expect(evaluate(counted, {readEntityEquipment: () => ({living: true, item: {id: null}})})).toBe(true);
  expect(evaluate(counted, {readEntityEquipment: () => ({living: true, item: {id: "minecraft:stick"}})})).toBe("equipped item count unavailable");
  expect(evaluate(data, {readEntityEquipment: () => ({living: true, item: {id: "minecraft:stick", count: 1}})})).toBe("equipped item components unavailable");
  expect(evaluate({effects: {speed: {}}}, {})).toBe("entity effect unavailable: minecraft:speed");
});
