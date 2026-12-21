import { describe, expect, it } from "vitest";
import { CommandParser, toCommandIR, type CommandTreeNode } from "../command/parser.ts";
import { chainHostProfile, functionHostProfile, profileHost, type HostProfile } from "./host-profile.ts";
import { runtimeLineRejection } from "./line-capability.ts";
import { prepareExecute, RuntimeState } from "./command.ts";

const lit = (children: NonNullable<CommandTreeNode["children"]>, executable = false): CommandTreeNode => ({type: "literal", children, ...(executable ? {executable} : {})});
const step = (parser: string, properties?: Record<string, unknown>): CommandTreeNode => ({type: "argument", parser, ...(properties ? {properties} : {}), redirect: ["execute"]});
const parser = new CommandParser({type: "root", children: {
  say: {type: "literal", executable: true},
  return: lit({run: {type: "literal"}}),
  data: lit({get: lit({entity: lit({target: {type: "argument", parser: "minecraft:entity", properties: {type: "entities", amount: "single"}, executable: true,
    children: {path: {type: "argument", parser: "minecraft:nbt_path", executable: true}}}})})}),
  execute: lit({
    run: {type: "literal"},
    as: lit({targets: step("minecraft:entity", {type: "entities", amount: "multiple"})}),
    in: lit({dimension: step("minecraft:dimension")}),
    positioned: lit({over: lit({heightmap: step("minecraft:heightmap")})}),
    summon: lit({entity: step("minecraft:resource", {registry: "minecraft:entity_type"})}),
    if: lit({
      loaded: lit({pos: {...step("minecraft:block_pos"), executable: true}}),
      block: lit({pos: {type: "argument", parser: "minecraft:block_pos", children: {block: step("minecraft:block_predicate")}}}),
      entity: lit({entities: step("minecraft:entity", {type: "entities", amount: "multiple"})}),
    }),
    unless: lit({
      block: lit({pos: {type: "argument", parser: "minecraft:block_pos", children: {block: step("minecraft:block_predicate")}}}),
      entity: lit({entities: step("minecraft:entity", {type: "entities", amount: "multiple"})}),
    }),
  }),
}}, {textFormat: "snbt", version: "26.3"});
const ir = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return toCommandIR(source, parsed.nodes);
};
const without = (...members: string[]): HostProfile => ({...functionHostProfile, members: new Set([...functionHostProfile.members].filter(m => !members.includes(m)))});

describe("runtimeLineRejection (#624)", () => {
  it("accepts lines the bundled host runs", () => {
    for (const source of ["say", "execute as @e run say", "execute if loaded ~ ~ ~ run say", "return run execute as @a run say", "data get entity @s Pos"]) {
      expect(runtimeLineRejection(ir(source), functionHostProfile), source).toBeUndefined();
      expect(runtimeLineRejection(ir(source), chainHostProfile), source).toBeUndefined();
    }
  });
  it("names the first step the host cannot compile, through return run", () => {
    expect(runtimeLineRejection(ir("execute positioned over world_surface run say"), functionHostProfile))
      .toMatchObject({kind: "executeStep", error: "unsupported execute step: execute positioned over"});
    expect(runtimeLineRejection(ir("return run execute summon minecraft:item run say"), functionHostProfile))
      .toMatchObject({kind: "executeStep", error: "unsupported execute step: execute summon minecraft:item (BE で召喚できない種類)"});
    expect(runtimeLineRejection(ir("execute if loaded ~ ~ ~ run say"), without("isLoaded")))
      .toMatchObject({kind: "executeStep", error: "unsupported execute step: execute if loaded"});
  });
  it("names the selector argument at fault instead of the subcommand (#783)", () => {
    for (const [source, error] of [
      ["execute as @e[tag=a,predicate=#demo:p] run say", "unsupported selector argument: predicate=#demo:p (execute as)"],
      ["execute if entity @e[sort=sideways] run say", "unsupported selector argument: sort (execute if entity)"],
      ["return run execute unless entity @a[gamemode=!hardcore] run say", "unsupported selector argument: gamemode (execute unless entity)"],
    ] as const) expect(runtimeLineRejection(ir(source), functionHostProfile), source).toMatchObject({kind: "selectorArgument", error});
  });
  it("accepts the selector arguments the runtime has evaluated since #581 (#783)", () => {
    for (const source of ["execute if entity @e[x_rotation=0..90] run say", "execute unless entity @s[y_rotation=-45..45] run say",
      "execute as @a[level=1..] run say", "execute as @e[type=#minecraft:skeletons] run say"]) {
      expect(runtimeLineRejection(ir(source), functionHostProfile), source).toBeUndefined();
    }
  });
  it("names the block tag of a block condition instead of the subcommand (#783)", () => {
    for (const kind of ["if", "unless"]) for (const profile of [functionHostProfile, chainHostProfile]) {
      expect(runtimeLineRejection(ir(`execute ${kind} block ~ ~ ~ #minecraft:logs run say`), profile))
        .toMatchObject({kind: "blockTag", error: `unsupported block tag: #minecraft:logs (execute ${kind} block)`, step: {kind}});
    }
    for (const block of ["stone", "chest{Items:[]}"]) expect(runtimeLineRejection(ir(`execute if block ~ ~ ~ ${block} run say`), functionHostProfile), block).toBeUndefined();
  });
  it("reports entity NBT selectors, and entity NBT the runtime cannot read in a nested terminal", () => {
    expect(runtimeLineRejection(ir("execute as @e[nbt={Inventory:[]}] run say"), functionHostProfile)).toMatchObject({kind: "selectorNbt"});
    expect(runtimeLineRejection(ir("return run data get entity @s Brain"), functionHostProfile)).toMatchObject({kind: "entityNbt"});
  });
  it("rejects execute in a dimension BE does not have (#656)", () => {
    for (const id of ["overworld", "minecraft:the_nether", "the_end"]) expect(runtimeLineRejection(ir(`execute in ${id} run say`), functionHostProfile), id).toBeUndefined();
    expect(runtimeLineRejection(ir("return run execute as @a in demo:room run say"), functionHostProfile))
      .toMatchObject({kind: "dimension", error: "unsupported dimension: demo:room", step: {kind: "in"}});
  });
  it("agrees with the runtime's own preparation of the line", () => {
    for (const source of ["execute in demo:room run say", "execute positioned over world_surface run say", "execute as @e[nbt={Inventory:[]}] run say", "execute as @e run say",
      "execute as @e[predicate=#demo:p] run say", "execute as @e[x_rotation=0..90] run say", "execute if block ~ ~ ~ #minecraft:logs run say", "execute if block ~ ~ ~ stone run say"]) {
      const state = new RuntimeState();
      state.host = profileHost(functionHostProfile);
      const prepared = prepareExecute(state, ir(source));
      const rejection = runtimeLineRejection(ir(source), functionHostProfile);
      expect(typeof prepared === "string", source).toBe(rejection !== undefined);
    }
  });
});
