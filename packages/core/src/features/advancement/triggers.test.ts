import { expect, it } from "vitest";
import { advancementGrants, readAdvancementTrigger, type AdvancementEvent } from "./triggers.ts";
import { readAdvancementDefinition } from "./state.ts";
import { RuntimeState, executeCommand } from "../../runtime/command.ts";
import type { RuntimeEntity } from "../../runtime/context.ts";
import { MappingLookup } from "../../mappings/mappings.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";

const player: RuntimeEntity = {id: "p", name: "Alice", type: "minecraft:player", tags: [], position: [0, 80, 0], rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 1.62};
const stack = (id: string, count = 1) => ({id: "minecraft:" + id, count, max: 64});
it("rejects unknown conditions without losing manual criteria and reports unsupported nested predicates", () => {
  for (const conditions of [{item: {components: {"minecraft:damage": 1}}}, {player: {equipment: {}}}, {unknown: true}]) {
    expect(readAdvancementTrigger({trigger: "using_item", conditions})).toHaveProperty("reason");
  }
  expect(readAdvancementTrigger({trigger: "inventory_changed", conditions: {slots: {empty: 34}}}, undefined, "1.20.6")).toHaveProperty("reason");
  const d = readAdvancementDefinition({criteria: {a: {trigger: "minecraft:unknown"}, b: {trigger: "impossible"}}})!;
  expect(d.criteria).toEqual(["a", "b"]);
  expect(d.triggers!.a).toHaveProperty("reason");
});
it("accepts wildcard consumption and supported IDs while reporting unsupported consumption", () => {
  const read = (conditions?: object) => readAdvancementTrigger({trigger: "consume_item", conditions});
  expect(read()).toEqual({trigger: "consume_item"});
  expect(read({item: {count: 2}})).toEqual({trigger: "consume_item", item: {count: 2}});
  expect(read({item: {items: ["bread", "honey_bottle"]}})).toMatchObject({
    item: {items: ["minecraft:bread", "minecraft:honey_bottle"]},
  });
  for (const items of ["stick", "crossbow", "custom:food", ["apple", "stick"]]) {
    expect(read({item: {items}})).toHaveProperty("reason", expect.stringContaining("no supported Bedrock consumption event"));
  }
  expect(read({item: {items: "bread", components: {"minecraft:lore": []}}})).toEqual({reason: "unsupported component minecraft:lore"});
});
it("maps exact item IDs and rejects tags, data variants and collapsed mappings", () => {
  const mappings = new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [], items: [
    {javaId: "test:source", bedrockId: "test:target"},
    {javaId: "test:a", bedrockId: "test:shared"}, {javaId: "test:b", bedrockId: "test:shared"},
    {javaId: "test:data", bedrockId: "test:variant", data: 1},
    {javaId: "minecraft:arrow", bedrockId: "minecraft:arrow"},
    {javaId: "minecraft:spectral_arrow", bedrockId: "minecraft:arrow"},
    {javaId: "minecraft:red_bed", bedrockId: "minecraft:bed", data: 14},
    {javaId: "minecraft:white_bed", bedrockId: "minecraft:bed", data: 0},
  ]});
  const read = (items: string) => readAdvancementTrigger({trigger: "using_item", conditions: {item: {items}}}, mappings);
  expect(read("test:source")).toMatchObject({item: {items: ["test:target"]}});
  expect(read("test:data")).toMatchObject({item: {items: ["test:variant"]}});
  expect(read("arrow")).toMatchObject({item: {items: ["minecraft:arrow"]}});
  for (const id of ["#test:tag", "test:a", "test:missing", "spectral_arrow", "red_bed", "white_bed"]) {
    expect(read(id)).toHaveProperty("reason");
  }
});
it("evaluates event stack counts, inventory combinations and player/target predicates before granting once", () => {
  const state = new RuntimeState({entities: () => [player], readBlock: () => undefined});
  const add = (id: string, trigger: string, conditions: object) => state.advancements.definitions.set(id, readAdvancementDefinition({criteria: {a: {trigger, conditions}}})!);
  add("test:single", "inventory_changed", {items: [{items: "diamond", count: {min: 2}}]});
  add("test:multi", "inventory_changed", {items: [{items: "diamond"}, {items: "emerald"}], slots: {occupied: 2, empty: 1}});
  add("test:target", "player_hurt_entity", {player: {location: {position: {y: 80}}}, entity: {type: "cow"}});
  const fire = (event: Omit<AdvancementEvent, "player">) => {
    const grants: string[] = [];
    for (const {ir, context} of advancementGrants(state, {...event, player})) {
      grants.push(ir.source);
      expect(executeCommand(state, ir, undefined, context).success).toBe(true);
    }
    return grants;
  };
  expect(fire({trigger: "inventory_changed", item: stack("emerald"), inventory: [stack("diamond", 2), stack("emerald"), undefined]})).toHaveLength(1);
  expect(fire({trigger: "inventory_changed", item: stack("diamond", 1), inventory: [stack("diamond", 2)]})).toEqual([]);
  expect(fire({trigger: "inventory_changed", item: stack("diamond", 2), inventory: [stack("diamond", 2)]})).toHaveLength(1);
  expect(fire({trigger: "inventory_changed", item: stack("diamond", 2), inventory: [stack("diamond", 2)]})).toEqual([]);
  expect(fire({trigger: "player_hurt_entity", entity: {...player, type: "minecraft:pig"}})).toEqual([]);
  expect(fire({trigger: "player_hurt_entity", entity: {...player, type: "minecraft:cow"}})).toHaveLength(1);
});
it("compares item components of every Java version's form, and presence alone for the custom_model_data predicate (#667)", () => {
  const read = (item: object, version?: string) => readAdvancementTrigger({trigger: "using_item", conditions: {item}}, undefined, version);
  const grants = (item: object, id: string, components: string, version?: string) => {
    const state = new RuntimeState({entities: () => [player], readBlock: () => undefined});
    state.advancements.definitions.set("test:a", readAdvancementDefinition({criteria: {a: {trigger: "using_item", conditions: {item}}}}, undefined, version)!);
    return [...advancementGrants(state, {trigger: "using_item", player, item: {...stack(id), components: parseSnbt(components) as NbtCompound}})].length === 1;
  };
  const model = '{"minecraft:custom_model_data":{strings:["2"]}}';
  expect(grants({predicates: {custom_model_data: {strings: ["1"]}}}, "stick", model)).toBe(true);
  expect(grants({predicates: {custom_model_data: {strings: ["1"]}}}, "stick", "{}")).toBe(false);
  expect(grants({components: {custom_model_data: {strings: ["1"]}}}, "stick", model)).toBe(false);
  expect(grants({nbt: "{CustomModelData:2}"}, "stick", '{"minecraft:custom_model_data":{floats:[2f]}}', "1.20.4")).toBe(true);
  expect(grants({nbt: "{env:1}"}, "stick", '{"minecraft:custom_data":{env:1,more:1b}}', "1.20.4")).toBe(true);
  expect(grants({nbt: "{env:1}"}, "stick", '{"minecraft:custom_data":{env:1b}}', "1.20.4")).toBe(false);
  expect(grants({components: {item_name: {text: "A"}}}, "stick", '{"minecraft:item_name":"A"}')).toBe(true);
  expect(grants({components: {item_name: "A"}}, "stick", '{"minecraft:item_name":{text:"A",color:"red"}}')).toBe(false);
  expect(grants({components: {enchantment_glint_override: true}}, "nether_star", "{}")).toBe(true);
  expect(grants({components: {enchantment_glint_override: false}}, "stick", "{}")).toBe(false);
  expect(read({components: {item_name: {text: "A", color: "red"}}})).toEqual({reason: "unsupported item_name field color"});
  expect(read({components: {item_name: '"A"'}}, "1.21.4")).toHaveProperty("reason");
  expect(read({nbt: "{a:1b}"})).toEqual({reason: "unsupported item field nbt"});
});
it("reads the tool and the block of block use triggers from a list or all_of, and the wear of an item (#897)", () => {
  const state = new RuntimeState({entities: () => [player], readBlock: (_, [x, y, z]) => ({kind: "block", tag: false, id: x === 3 && y === 64 && z === -5 ? "minecraft:ender_chest" : "minecraft:stone", states: {}})});
  const add = (id: string, trigger: string, conditions: object) => state.advancements.definitions.set(id, readAdvancementDefinition({criteria: {a: {trigger, conditions}}})!);
  const chest = {condition: "minecraft:location_check", predicate: {block: {blocks: "minecraft:ender_chest"}}}, tool = {type: "match_tool", predicate: {items: "dirt"}};
  add("b:any", "any_block_use", {});
  add("b:list", "any_block_use", {location: [chest, tool]});
  add("b:all_of", "any_block_use", {location: {type: "minecraft:all_of", terms: [tool, chest]}});
  add("w:left", "item_durability_changed", {durability: {max: 10}, delta: -1});
  const fire = (event: Omit<AdvancementEvent, "player">) => [...advancementGrants(state, {...event, player})].map(g => g.ir.source.split(" ").at(-2));
  expect(fire({trigger: "any_block_use", block: [3.5, 64.5, -4.5], item: stack("dirt")})).toEqual(["b:any", "b:list", "b:all_of"]);
  expect(fire({trigger: "any_block_use", block: [3.5, 64.5, -4.5]})).toEqual(["b:any"]);
  expect(fire({trigger: "any_block_use", block: [3.5, 65.5, -4.5], item: stack("dirt")})).toEqual(["b:any"]);
  expect(fire({trigger: "item_durability_changed", item: stack("bow"), wear: {durability: 10, delta: -1}})).toEqual(["w:left"]);
  expect(fire({trigger: "item_durability_changed", item: stack("bow"), wear: {durability: 11, delta: -1}})).toEqual([]);
  expect(fire({trigger: "item_durability_changed", item: stack("bow"), wear: {durability: 10, delta: -2}})).toEqual([]);
  const read = (location: unknown) => readAdvancementTrigger({trigger: "item_used_on_block", conditions: {location}});
  expect(read([tool, tool])).toEqual({reason: "unsupported repeated match_tool"});
  expect(read({type: "inverted", term: tool})).toEqual({reason: "unsupported condition minecraft:match_tool"});
  expect(read([{condition: "block_state_property", block: "stone"}])).toEqual({reason: "unsupported condition minecraft:block_state_property"});
  // The shape of Java 1.19 and earlier.
  expect(read({block: {blocks: ["stone"]}})).toHaveProperty("reason");
});
it("tests the causing and the direct entity of damage, and fails when either is absent (#667)", () => {
  const read = (trigger: string, conditions: object) => readAdvancementTrigger({trigger, conditions});
  const cow = {...player, id: "cow", type: "minecraft:cow", tags: ["target"]}, arrow = {...player, id: "arrow", type: "minecraft:arrow"};
  const state = new RuntimeState({entities: () => [player], readBlock: () => undefined});
  const add = (id: string, trigger: string, conditions: object) => state.advancements.definitions.set(id, readAdvancementDefinition({criteria: {a: {trigger, conditions}}})!);
  add("k:any", "player_killed_entity", {});
  add("k:arrow", "player_killed_entity", {entity: {nbt: "{Tags:[target]}"}, killing_blow: {direct_entity: {type: "arrow"}, source_entity: {type: "player"}}});
  add("h:both", "entity_hurt_player", {player: [], damage: {source_entity: {nbt: "{Tags:[target]}"}, type: {source_entity: {type: "cow"}, direct_entity: {type: "arrow"}}}});
  const fire = (event: Omit<AdvancementEvent, "player">) => [...advancementGrants(state, {...event, player})].map(g => g.ir.source.split(" ").at(-2));
  expect(fire({trigger: "player_killed_entity", entity: cow})).toEqual(["k:any"]);
  expect(fire({trigger: "player_killed_entity", entity: cow, source: player, direct: player})).toEqual(["k:any"]);
  expect(fire({trigger: "player_killed_entity", entity: cow, source: player, direct: arrow})).toEqual(["k:any", "k:arrow"]);
  expect(fire({trigger: "entity_hurt_player"})).toEqual([]);
  expect(fire({trigger: "entity_hurt_player", source: cow, direct: cow})).toEqual([]);
  expect(fire({trigger: "entity_hurt_player", source: {...cow, tags: []}, direct: arrow})).toEqual([]);
  expect(fire({trigger: "entity_hurt_player", source: cow, direct: arrow})).toEqual(["h:both"]);
  expect(read("entity_hurt_player", {damage: {dealt: {min: 1}}})).toEqual({reason: "unsupported damage field dealt"});
  expect(read("player_killed_entity", {killing_blow: {tags: []}})).toEqual({reason: "unsupported damage source field tags"});
});
it("tests the recipe and its ingredients, each with an item of its own (#1633)", () => {
  const read = (conditions: object, version?: string) => readAdvancementTrigger({trigger: "recipe_crafted", conditions}, undefined, version);
  const state = new RuntimeState({entities: () => [player], readBlock: () => undefined});
  const add = (id: string, conditions: object) => state.advancements.definitions.set(id, readAdvancementDefinition({criteria: {a: {trigger: "recipe_crafted", conditions}}})!);
  add("r:any", {recipes: "stick"});
  add("r:old", {recipe_id: "minecraft:stick"});
  add("r:list", {recipes: ["a:other", "minecraft:stick"], ingredients: [{items: "oak_planks"}]});
  add("r:two", {recipes: "stick", ingredients: [{items: "oak_planks"}, {items: "oak_planks"}]});
  add("r:both", {recipes: "stick", ingredients: [{items: ["birch_planks"]}, {items: "oak_planks"}]});
  add("r:other", {recipes: "a:other"});
  const fire = (recipe: string, ...ids: string[]) => [...advancementGrants(state, {trigger: "recipe_crafted", player, craft: {recipe, ingredients: ids.map(id => stack(id))}})].map(g => g.ir.source.split(" ").at(-2));
  expect(fire("minecraft:stick", "oak_planks", "birch_planks")).toEqual(["r:any", "r:old", "r:list", "r:both"]);
  expect(fire("minecraft:stick", "oak_planks", "oak_planks")).toEqual(["r:any", "r:old", "r:list", "r:two"]);
  expect(fire("a:other", "birch_planks")).toEqual(["r:other"]);
  expect(read({})).toEqual({reason: "recipe_crafted names no recipe"});
  expect(read({recipes: "#a:tag"})).toHaveProperty("reason");
  expect(read({recipes: "stick", ingredients: [{count: {min: 2}}]})).toEqual({reason: "unsupported ingredient count"});
});

it("reads the item names of the source version, whatever the icon is (#1680)", () => {
  const mappings = new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, blocks: [],
    items: [{javaId: "minecraft:short_grass", bedrockId: "minecraft:short_grass"}]});
  const read = (version: string) => readAdvancementDefinition({display: {icon: {item: "minecraft:grass"}, title: "", description: ""},
    criteria: {a: {trigger: "minecraft:inventory_changed", conditions: {items: [{items: ["minecraft:grass"]}]}}}}, mappings, version);
  expect(read("1.20.2")).toEqual({criteria: ["a"], requirements: [["a"]], triggers: {a: {trigger: "inventory_changed", items: [{items: ["minecraft:short_grass"]}]}}});
  expect(read("1.20.3")!.triggers).toEqual({a: {reason: "inexact item mapping minecraft:grass"}});
});
