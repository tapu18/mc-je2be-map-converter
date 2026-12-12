import { expect, it } from "vitest";
import { advancementGrants, readAdvancementTrigger, type AdvancementEvent } from "./triggers.ts";
import { readAdvancementDefinition } from "./state.ts";
import { RuntimeState, executeCommand } from "../../runtime/command.ts";
import type { RuntimeEntity } from "../../runtime/context.ts";
import { MappingLookup } from "../../mappings/mappings.ts";

const player: RuntimeEntity = {id: "p", name: "Alice", type: "minecraft:player", tags: [], position: [0, 80, 0], rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 1.62};
const stack = (id: string, count = 1) => ({id: "minecraft:" + id, count, max: 64});
it("rejects unknown conditions without losing manual criteria and reports unsupported nested predicates", () => {
  for (const conditions of [{item: {components: {}}}, {player: {equipment: {}}}, {unknown: true}]) {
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
  expect(read({item: {items: "bread", components: {}}})).toEqual({reason: "unsupported field components"});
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
