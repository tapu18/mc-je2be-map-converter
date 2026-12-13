import { describe, expect, it } from "vitest";
import { compileMacroTemplate } from "../command/macro-template.ts";
import { CommandParser, type CommandTreeNode } from "../command/parser.ts";
import { functionHostProfile } from "./host-profile.ts";
import { macroLineRejection, macroLineWarnings } from "./macro-capability.ts";

type Children = NonNullable<CommandTreeNode["children"]>;
const lit = (children: Children = {}, executable = false): CommandTreeNode => ({type: "literal", children, ...(executable ? {executable} : {})});
const arg = (parser: string, children: Children = {}, properties?: Record<string, unknown>): CommandTreeNode =>
  ({type: "argument", parser, children, ...(properties ? {properties} : {}), ...(Object.keys(children).length ? {} : {executable: true})});
const step = (parser: string, properties?: Record<string, unknown>): CommandTreeNode =>
  ({type: "argument", parser, executable: true, redirect: ["execute"], ...(properties ? {properties} : {})});
const one = {type: "entities", amount: "single"}, many = {type: "entities", amount: "multiple"};
const parser = new CommandParser({type: "root", children: {
  say: lit({message: arg("minecraft:message")}),
  function: lit({name: arg("minecraft:function")}),
  return: lit({run: {type: "literal"}}),
  team: lit({add: lit({team: arg("minecraft:team")})}),
  kill: lit({targets: arg("minecraft:entity", {}, many)}),
  summon: lit({entity: arg("minecraft:resource", {pos: arg("minecraft:vec3", {nbt: arg("minecraft:nbt_compound_tag")})}, {registry: "minecraft:entity_type"})}),
  data: lit({
    merge: lit({entity: lit({target: arg("minecraft:entity", {nbt: arg("minecraft:nbt_compound_tag")}, one)})}),
    remove: lit({entity: lit({target: arg("minecraft:entity", {path: arg("minecraft:nbt_path")}, one)})}),
    get: lit({entity: lit({target: arg("minecraft:entity", {path: arg("minecraft:nbt_path")}, one)}), block: lit({targetPos: arg("minecraft:block_pos")})}),
    modify: lit({
      entity: lit({target: arg("minecraft:entity", {targetPath: arg("minecraft:nbt_path", {set: lit({value: lit({value: arg("minecraft:nbt_tag")})})})}, one)}),
      storage: lit({target: arg("minecraft:resource_location", {targetPath: arg("minecraft:nbt_path", {set: lit({value: lit({value: arg("minecraft:nbt_tag")})})})})}),
    }),
  }),
  execute: lit({
    run: {type: "literal"},
    as: lit({targets: step("minecraft:entity", many)}),
    on: lit({target: {type: "literal", redirect: ["execute"]}}),
    in: lit({dimension: step("minecraft:dimension")}),
    positioned: lit({pos: step("minecraft:vec3"), over: lit({heightmap: step("minecraft:heightmap")})}),
    if: lit({
      loaded: lit({pos: step("minecraft:block_pos")}),
      biome: lit({pos: arg("minecraft:block_pos", {biome: step("minecraft:resource_or_tag", {registry: "minecraft:worldgen/biome"})})}),
      data: lit({entity: lit({source: arg("minecraft:entity", {path: step("minecraft:nbt_path")}, one)})}),
    }),
  }),
}}, {textFormat: "snbt", version: "26.3"});
const compile = (source: string) => {
  const template = compileMacroTemplate(parser, source, "26.3");
  if (!template.ok) throw Error(`${source}: ${template.reason}`);
  return template.ir;
};
const reject = (source: string) => macroLineRejection(compile(source), functionHostProfile, {blocks: {blocks: [], defaults: {}}});

describe("macroLineRejection (#808)", () => {
  it.each([
    ["$execute positioned over world_surface run say $(x)", "executeStep", "unsupported execute step: execute positioned over"],
    ["$execute if biome $(x) $(y) $(z) #minecraft:is_ocean run say a", "executeStep", "unsupported execute step: execute if biome"],
    ["$execute in demo:room run say $(x)", "dimension", "unsupported dimension: demo:room"],
    ["$execute on target run say $(x)", "executeTarget", "unsupported execute on target"],
    ["$execute as @e[tag=$(t),nbt={Inventory:[]}] run say a", "selectorNbt", "nbt= cannot read Inventory"],
    ["$execute as @e[nbt={data:{id:$(id)}}] run say a", "selectorNbt", "nbt= cannot read data"],
    ["$execute as @e[tag=$(t),predicate=#demo:p] run say a", "selectorArgument", "predicate=#demo:p"],
    ["$execute if data entity $(who) Brain run say a", "entityCondition", "Brain"],
    ["$data merge entity $(who) {start_interpolation:0,text:'$(t)'}", "entityNbt", "start_interpolation"],
    ["$data merge entity @s {Glowing:$(v)}", "entityNbt", "Glowing"],
    ["$data modify entity @s Brain.$(key) set value 1", "entityNbt", "unsupported entity NBT"],
    ["$return run data modify entity @s HandItems[$(i)] set value {}", "entityNbt", "HandItems"],
    ["$data get block $(x) $(y) $(z)", "blockNbt", "unsupported block NBT: reading the whole"],
    ["$team add $(t)", "native", "team の実行時書き換えは未対応"],
  ])("reports %s", (source, kind, error) => {
    expect(reject(source)).toEqual({kind, error: expect.stringContaining(error)});
  });

  it.each([
    "$say $(x)", "$function $(f)", "$kill $(who)", "$kill @e[type=$(type)]", "$kill @e[gamemode=$(mode),sort=$(sort),limit=$(n)]",
    "$execute in $(dimension) run say a", "$execute in demo:$(room) run say a",
    "$execute positioned $(x) $(y) $(z) run say a", "$execute if loaded $(x) $(y) $(z) run say a",
    "$execute as @e[nbt={$(key):1b}] run say a", "$execute if data entity @s $(path) run say a",
    "$data modify storage demo:a k set value $(v)", "$data modify storage demo:a $(path).x set value 1",
    "$data modify entity @s $(path) set value 1", "$data modify entity @s Pos[$(i)] set value 1d", "$data modify entity @s equipment.$(slot) set value {}",
    "$data remove entity @s $(path)", "$data get entity @s $(path)",
    "$data merge entity @s $(nbt)", "$data merge entity @s {$(key):1b}", "$data merge entity @s {Fire:$(v)}",
    "$summon pig ~ ~ ~ $(nbt)", "$summon pig ~ ~ ~ {Tags:$(tags),Rotation:[$(yaw)f,0f]}", "$summon block_display ~ ~ ~ {transformation:$(m)}",
  ])("stays silent when some value runs: %s", source => {
    expect(reject(source)).toBeUndefined();
    expect(macroLineWarnings(compile(source)).filter(warning => warning.includes("未対応キー"))).toEqual([]);
  });

  it("judges native delegation only when the line's block rows are known", () => {
    expect(macroLineRejection(compile("$team add $(t)"), functionHostProfile)).toBeUndefined();
  });

  it("shows the hole, not the sample, in the reason", () => {
    expect(reject("$data get entity @s foo.$(key)")?.error).toContain("foo.$(key)");
  });

  it("warns about summon keys that no value can support", () => {
    const warnings = macroLineWarnings(compile("$summon pig ~ ~ ~ {Silent:$(v)b,Passengers:[{id:'$(id)'}],Invisible:$(i)b,Tags:['$(t)'],$(key):1b}"));
    expect(warnings).toEqual([expect.stringMatching(/未対応キー: Silent /), expect.stringMatching(/未対応キー: Passengers /)]);
    expect(macroLineWarnings(compile("$data merge entity @s {Silent:$(v)b}"))).toEqual([]);
  });
});
