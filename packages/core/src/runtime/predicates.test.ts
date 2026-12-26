import { expect, it } from "vitest";
import { defaultExecutionContext, selectEntities, type ExecutionHost } from "./context.ts";
import { PredicateState, predicateProblems, readPredicate } from "./predicates.ts";
import { RuntimeState } from "./command.ts";
import { loadDatapacks } from "./datapacks.ts";
import { MappingLookup } from "../mappings/mappings.ts";
import { nbt } from "../nbt/nbt.ts";
import type { NbtPathNode } from "../command/arguments.ts";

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
  expect(hand({nbt: "{display:{Name:'x'}}"}, "1.20.4")).toEqual(["equipment: unsupported legacy item NBT display; only a static Name is compared"]);
  expect(hand({nbt: "{CustomModelData:1,a:1b}"}, "1.20.4")).toEqual(["equipment: unsupported legacy item NBT that mixes custom and vanilla keys"]);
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

it("rejects the forms of the conditions added in #914 that it cannot evaluate", () => {
  const entity = (predicate: object, version?: string) => predicateProblems(readPredicate({condition: "minecraft:entity_properties", entity: "this", predicate}, undefined, version));
  const at = (predicate: object, version?: string) => predicateProblems(readPredicate({condition: "minecraft:location_check", predicate}, undefined, version));
  expect(entity({type_specific: {type: "minecraft:sheep"}})).toEqual(["type_specific: unsupported type minecraft:sheep"]);
  expect(entity({type_specific: {type: "player", stats: []}})).toEqual(["type_specific: unsupported player field stats"]);
  expect(entity({type_specific: {type: "player", looking_at: {team: "a"}}})).toEqual(["type_specific: looking_at: unsupported field team"]);
  expect(entity({type_specific: {type: "player", gamemode: "spectator"}}, "1.21")).toEqual([]);
  for (const range of ["container.54", "hotbar.9", "enderchest.0", "armor.body", "container.x"]) expect(entity({slots: {[range]: {}}})).toEqual([`slots: unsupported slot range ${range}`]);
  expect(at({fluid: {fluids: "#probe:liquid"}})).toEqual(["unsupported fluid tag probe:liquid"]);
  expect(at({fluid: {fluids: "minecraft:water", state: {}}})).toEqual(["unsupported fluid field state"]);
  // Only the text of a text_display is compared, and the type must be fixed.
  expect(entity({nbt: '{text:"a"}'})[0]).toContain("cannot read text");
  expect(entity({type: "minecraft:text_display", nbt: '{text:"a",width:1f}'})[0]).toContain("cannot read text");
  // Java compares the stored form of a name in nbt, unlike in components.
  expect(entity({nbt: '{SelectedItem:{components:{"minecraft:custom_name":"a"}}}'})[0]).toContain("cannot read SelectedItem.components");
  for (const stack of ["{count:1}", "{Count:1}", "{tag:{}}", "{tag:{Damage:1}}", "{tag:{display:{Lore:[]}}}"]) expect(entity({nbt: `{Item:${stack}}`}, "1.20.4"), stack).toHaveLength(1);
  expect(predicateProblems(readPredicate({type: "minecraft:time_check", clock: "minecraft:the_end", value: 1}))).toEqual(["unsupported clock minecraft:the_end"]);
  expect(predicateProblems(readPredicate({type: "minecraft:int_value_check", value: {type: "minecraft:uniform"}, test: 1}))).toEqual(["unsupported score limit provider minecraft:uniform"]);
});

it("reads the effects in nbt by the number up to 1.20.1 and by the name since (#1668)", () => {
  const problems = (text: string, version: string) => predicateProblems(readPredicate({condition: "entity_properties", entity: "this", predicate: {nbt: text}}, undefined, version));
  expect(problems("{ActiveEffects:[{Id:1}]}", "1.20.1")).toEqual([]);
  expect(problems("{ActiveEffects:[{Id:1}]}", "1.20.2")[0]).toContain("cannot read ActiveEffects");
  expect(problems('{active_effects:[{id:"minecraft:speed"}]}', "1.20.1")).toEqual([]);
  expect(problems("{ActiveEffects:[{Id:1,Amplifier:1b}]}", "1.20.1")[0]).toContain("anything but the id");
  expect(problems("{SelectedItem:{tag:{CustomPotionEffects:[{Id:1}]}}}", "1.20.1")[0]).toContain("custom_potion_effects");
  const item = (version: string) => predicateProblems(readPredicate({condition: "entity_properties", entity: "this", predicate: {equipment: {mainhand: {nbt: "{CustomPotionEffects:[{Id:1}]}"}}}}, undefined, version));
  expect(item("1.20.1")[0]).toContain("custom_potion_effects");
  expect(item("1.20.2")).toEqual([]);
});

it("reports reads the host cannot answer as errors, and scores read by value_check as shared state (#914)", () => {
  const player = {id: "p", name: "P", type: "minecraft:player", tags: [], position: [0, 0, 0] as [number, number, number], dimension: context.dimension, eyeHeight: 1, rotation: [0, 0] as [number, number]};
  const evaluate = (predicate: object, members: Partial<ExecutionHost> = {}) => {
    const state = new PredicateState();
    state.definitions.set("test:p", readPredicate({condition: "inverted", term: {condition: "entity_properties", entity: "this", predicate}}));
    return state.evaluate("test:p", {...context, executor: "p"}, {entities: () => [player], readBlock: () => undefined, ...members});
  };
  expect(evaluate({slots: {"container.0": {}}})).toBe("host cannot read entity slots");
  expect(evaluate({type_specific: {type: "player", looking_at: {}}})).toBe("looked at entity unavailable");
  expect(evaluate({type_specific: {type: "player", gamemode: "survival"}})).toBe("player game mode unavailable");
  expect(evaluate({type_specific: {type: "player", looking_at: {}}}, {lookedAtEntity: () => ({error: "gone"})})).toBe("gone");
  expect(evaluate({type: "#minecraft:undead"})).toBe("entity type tag unavailable: minecraft:undead");
  expect(evaluate({location: {fluid: {}}})).toBe("location fluid read unavailable");
  const state = new PredicateState(), score = {type: "minecraft:score", target: {type: "minecraft:fixed", name: "#a"}, score: "o"};
  state.definitions.set("test:v", readPredicate({type: "minecraft:int_value_check", value: score, test: {min: {...score, target: {type: "minecraft:context", target: "this"}}}}));
  state.definitions.set("test:s", readPredicate({condition: "entity_properties", entity: "this", predicate: {vehicle: {slots: {}, nbt: "{Tags:[a]}"}}}));
  expect(state.stateReads("test:v")).toEqual([{state: "score o", holder: "#a"}, {state: "score o"}]);
  expect(state.stateReads("test:s")).toEqual([{state: "items"}, {state: "tag a"}]);
});

it("reads the names of the source version in items, blocks and entity NBT (#1680)", () => {
  const tables = {schemaVersion: 1 as const, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}},
    items: ["short_grass", "iron_chain"].map(id => ({javaId: `minecraft:${id}`, bedrockId: `minecraft:${id}`})),
    blocks: ["short_grass", "iron_chain"].map(id => ({java: {id: `minecraft:${id}`, states: {}}, bedrock: {id: `minecraft:${id}`, states: {}}}))};
  const mappings = new MappingLookup(tables);
  const hand = (id: string) => ({condition: "minecraft:entity_properties", entity: "this", predicate: {equipment: {mainhand: {items: [id]}}}});
  const block = (id: string) => ({condition: "minecraft:location_check", predicate: {block: {blocks: [id]}}});
  for (const [old, current, last, next] of [["grass", "short_grass", "1.20.2", "1.20.3"], ["chain", "iron_chain", "1.21.8", "1.21.9"]] as const) {
    for (const id of [old, `minecraft:${old}`, current]) {
      expect(readPredicate(hand(id), mappings, last)).toMatchObject({kind: "entity", properties: {equipment: {mainhand: {items: [`minecraft:${current}`]}}}});
      expect(readPredicate(block(id), mappings, last)).toMatchObject({kind: "location", location: {block: {blocks: [`minecraft:${current}`], bedrock: [{id: `minecraft:${current}`}]}}});
    }
    // Java of the next release does not load these files.
    expect(predicateProblems(readPredicate(hand(old), mappings, next))).toEqual([`equipment: inexact item mapping minecraft:${old}`]);
    expect(predicateProblems(readPredicate(block(old), mappings, next))).toEqual([`block mapping minecraft:${old}: unknown-block`]);

    const holds = (id: string, version: string) => {
      const state = new PredicateState(), dropped = {id: "e", type: "minecraft:item", tags: [], position: [0, 0, 0] as [number, number, number], dimension: context.dimension, eyeHeight: 0, rotation: [0, 0] as [number, number]};
      const predicate = readPredicate({condition: "minecraft:entity_properties", entity: "this", predicate: {nbt: `{Item:{id:"${id}"}}`}}, mappings, version);
      state.definitions.set("test:p", JSON.parse(JSON.stringify(predicate)));
      return state.evaluate("test:p", {...context, executor: "e"}, {entities: () => [dropped], readBlock: () => undefined,
// The host compares the stack, which has the current ID.
        readEntityItemNbt: (_id: string, path: readonly NbtPathNode[]) => {
          const step = path.find(one => one.kind === "filter"), tested = step?.kind === "filter" && step.filter.type === "compound" ? step.filter.value.get("id")?.value : undefined;
          return {ok: true, values: tested === `minecraft:${current}` ? [nbt.int(1)] : []};
        }} as unknown as ExecutionHost);
    };
    expect(holds(`minecraft:${old}`, last)).toBe(true);
    expect(holds(`minecraft:${old}`, next)).toBe(false);
    // Java saves the namespace, so this matches nothing.
    expect(holds(old, last)).toBe(false);
  }
});
