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
    positioned: lit({over: lit({heightmap: step("minecraft:heightmap")})}),
    summon: lit({entity: step("minecraft:resource", {registry: "minecraft:entity_type"})}),
    if: lit({loaded: lit({pos: {...step("minecraft:block_pos"), executable: true}})}),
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
    expect(runtimeLineRejection(ir("return run execute summon minecraft:pig run say"), functionHostProfile))
      .toMatchObject({kind: "executeStep", error: "unsupported execute step: execute summon"});
    expect(runtimeLineRejection(ir("execute if loaded ~ ~ ~ run say"), without("isLoaded")))
      .toMatchObject({kind: "executeStep", error: "unsupported execute step: execute if loaded"});
  });
  it("reports entity NBT selectors, and entity NBT the runtime cannot read in a nested terminal", () => {
    expect(runtimeLineRejection(ir("execute as @e[nbt={Inventory:[]}] run say"), functionHostProfile)).toMatchObject({kind: "selectorNbt"});
    expect(runtimeLineRejection(ir("return run data get entity @s Brain"), functionHostProfile)).toMatchObject({kind: "entityNbt"});
  });
  it("agrees with the runtime's own preparation of the line", () => {
    for (const source of ["execute positioned over world_surface run say", "execute as @e[nbt={Inventory:[]}] run say", "execute as @e run say"]) {
      const state = new RuntimeState();
      state.host = profileHost(functionHostProfile);
      const prepared = prepareExecute(state, ir(source));
      const rejection = runtimeLineRejection(ir(source), functionHostProfile);
      expect(typeof prepared === "string", source).toBe(rejection !== undefined);
    }
  });
});
