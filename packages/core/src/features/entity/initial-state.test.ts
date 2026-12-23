import { expect, it } from "vitest";
import { parseSnbt } from "../../command/snbt.ts";
import { deserializeStorage } from "../../command/ir-codec.ts";
import { prepareEntityInitialState, initialEntityKeys } from "./initial-state.ts";
const prepare = (source: string, type = "minecraft:armor_stand", format: "json" | "snbt" = "snbt") => {
  const nbt = parseSnbt(source);
  if (nbt.type !== "compound") throw Error("expected compound");
  return prepareEntityInitialState(type, nbt, format);
};
it("records all ten frequent keys and rejects unavailable behavior with a reason", () => {
  const {state, issues} = prepare('{Invulnerable:1b,PersistenceRequired:1b,DeathLootTable:"minecraft:empty",Invisible:1b,NoGravity:1b,Marker:1b,Health:8f,Silent:1b,NoAI:1b,CustomName:"Hello"}');
  expect(state).toMatchObject({persistent:true,invisible:true,noGravity:true,health:8,name:{display:"Hello"}});
  expect(issues.map(i => i.field)).toEqual(["Invulnerable","DeathLootTable","Marker","Health","Silent","NoAI"]);
  expect(issues.every(i => i.reason.length > i.field.length)).toBe(true);
  expect(Object.keys(initialEntityKeys)).toContain("active_effects");
});
it("normalizes modern and legacy static names identically and preserves styles", () => {
  const modern = prepare('{CustomName:{text:"Hi",color:"gold"}}');
  const legacy = prepare(`{CustomName:'{"text":"Hi","color":"gold"}'}`, "minecraft:pig", "json");
  expect(legacy).toEqual(modern);
  expect(deserializeStorage(modern.state.name!.stored!).value.get("name")).toEqual(parseSnbt('{text:"Hi",color:"gold"}'));
});
it("diagnoses unsupported type, malformed fields and dynamic names independently", () => {
  const {state, issues} = prepare('{Invisible:1b,PersistenceRequired:"yes",Health:-1f,CustomName:{selector:"@s"}}', "minecraft:pig");
  expect(state).toEqual({});
  expect(issues.map(i => i.field)).toEqual(["Invisible","PersistenceRequired","Health","CustomName"]);
  expect(prepare('{Invisible:0b,PersistenceRequired:0b}').state).toEqual({invisible:false,persistent:false});
});
it("records equipment by Script API slot with Java item IDs and diagnoses what it omits (#671)", () => {
  const {state, issues} = prepare('{equipment:{head:{id:"minecraft:diamond_helmet",count:1},feet:{id:"golden_boots",components:{"minecraft:damage":3}},mainhand:{id:"minecraft:stick",count:2,components:{"minecraft:custom_name":"x"}},offhand:{id:"minecraft:air"},body:{id:"minecraft:diamond_horse_armor"}}}');
  expect(state.equipment).toEqual([
    {slot: "Head", type: "minecraft:diamond_helmet", count: 1},
    {slot: "Feet", type: "minecraft:golden_boots", count: 1, damage: 3},
    {slot: "Mainhand", type: "minecraft:stick", count: 2},
  ]);
  expect(issues.map(i => i.field)).toEqual(["equipment.Mainhand", "equipment.Body"]);
  expect(prepare('{equipment:"x"}').issues).toEqual([{field: "equipment", reason: "equipment: expected a compound"}]);
});
it("stops copper golems only (#1179)", () => {
  expect(prepare("{NoAI:1b}", "minecraft:copper_golem")).toEqual({state: {noAi: true}, issues: []});
  expect(prepare("{NoAI:0b}", "minecraft:copper_golem")).toEqual({state: {noAi: false}, issues: []});
  expect(prepare("{NoAI:1b}", "minecraft:zombie")).toMatchObject({state: {}, issues: [{field: "NoAI", reason: expect.stringMatching(/^NoAI: .*minecraft:zombie$/)}]});
  // #1295: other walking mobs stop the same way.
  for (const type of ["minecraft:cat", "minecraft:villager"]) expect(prepare("{NoAI:1b}", type)).toEqual({state: {noAi: true}, issues: []});
});
