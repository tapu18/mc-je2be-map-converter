import { describe, expect, it } from "vitest";
import { normalizeCommandIR } from "../../command/normalize-command.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbtToPlain } from "../../java/world.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { displayRuntime, prepareDisplay } from "./display.ts";

const compound = (snbt: string) => parseSnbt(snbt) as NbtCompound;
const summon = (type: string, snbt: string): CommandIR => ({source: "", context: [], command: {name: "summon", nodes: [
  {kind: "argument", name: "entity", parser: "minecraft:resource", start: 0, end: 0, value: {kind: "resource", id: type, tag: false}},
  {kind: "argument", name: "nbt", parser: "minecraft:nbt_compound_tag", start: 0, end: 0, value: {kind: "nbt", value: compound(snbt)}},
]}});
const prepared = (ir: CommandIR) => {
  const node = ir.command!.nodes[1]!.value;
  if (node?.kind !== "nbt" || node.value.type !== "compound") throw Error("compound expected");
  return nbtToPlain(prepareDisplay("minecraft:block_display", node.value)) as Record<string, unknown>;
};
const identity = {translation: [0, 0, 0], scale: [1, 1, 1], left_rotation: [0, 0, 0, 1], right_rotation: [0, 0, 0, 1]};

// Expected values: scenarios/convert/display-summon-legacy.java*.json and display-summon-mixed-lists.java*.json (#782).
describe("block_state {Name, Properties} from Java 1.20–26.2", () => {
  it.each([
    ['{block_state:{Name:"minecraft:stone"}}', "minecraft:stone"],
    ['{block_state:{Name:"minecraft:oak_log",Properties:{axis:"x"}}}', {id: "minecraft:oak_log", properties: {axis: "x"}}],
    ['{block_state:{Name:"minecraft:stone",id:"minecraft:oak_log"}}', "minecraft:stone"],
    ['{block_state:{Properties:{axis:"x"}}}', "minecraft:air"],
  ])("%s is runtime with the older Java's block", (snbt, expected) => {
    for (const version of ["1.20.6", "1.21.10", "26.2"]) {
      const normalized = normalizeCommandIR(summon("minecraft:block_display", snbt), version);
      if (!normalized.ok) throw Error(normalized.reason);
      expect(displayRuntime.assess({status: "parsed", ir: normalized.ir}).status, version).toBe("runtime");
      expect(prepared(normalized.ir).block_state, version).toEqual(expected);
    }
  });
  it("adds the default states that the summon leaves out, when they are known (#1419)", () => {
    const defaults = (name: string) => name === "minecraft:stone_button" ? {face: "wall", facing: "north", powered: "false"} : undefined;
    for (const [snbt, expected] of [
      ['{block_state:{Name:"stone_button",Properties:{facing:"east"}}}', {id: "minecraft:stone_button", properties: {face: "wall", facing: "east", powered: "false"}}],
      ['{block_state:{Name:"minecraft:stone"}}', "minecraft:stone"],
    ] as const) {
      const normalized = normalizeCommandIR(summon("minecraft:block_display", snbt), "1.20.4", defaults);
      if (!normalized.ok) throw Error(normalized.reason);
      expect(prepared(normalized.ir).block_state).toEqual(expected);
    }
  });
  it("keeps 26.3 semantics: Name is ignored and id is read", () => {
    const ir = summon("minecraft:block_display", '{block_state:{Name:"minecraft:stone"}}');
    const normalized = normalizeCommandIR(ir, "26.3");
    if (!normalized.ok) throw Error(normalized.reason);
    expect(displayRuntime.assess({status: "parsed", ir: normalized.ir}).status).toBe("runtime");
    expect(prepared(normalized.ir).block_state).toBe("minecraft:air");
    expect(prepared(summon("minecraft:block_display", '{block_state:{Name:"minecraft:stone",id:"minecraft:oak_log"}}')).block_state).toBe("minecraft:oak_log");
  });
  it("leaves other summons and the original IR untouched", () => {
    const ir = summon("minecraft:item_display", '{block_state:{Name:"minecraft:stone"}}');
    const normalized = normalizeCommandIR(ir, "1.21.10");
    expect(normalized.ok && normalized.ir.command!.nodes[1]).toEqual(ir.command!.nodes[1]);
    const block = summon("minecraft:block_display", '{block_state:{Name:"minecraft:stone"}}');
    normalizeCommandIR(block, "1.21.10");
    expect(block.command!.nodes[1]).toEqual(summon("minecraft:block_display", '{block_state:{Name:"minecraft:stone"}}').command!.nodes[1]);
  });
});

describe("transformation lists", () => {
  it("unwraps the {\"\": n} elements of 1.21.5+ mixed int/float/double lists", () => {
    const ir = summon("minecraft:block_display", "{transformation:{translation:[0,0.5f,1d],left_rotation:[0,0f,0f,1f],scale:[1f,2d,1f],right_rotation:[0f,0f,0f,1]}}");
    expect(displayRuntime.assess({status: "parsed", ir}).status).toBe("runtime");
    expect(prepared(ir).transformation).toEqual({translation: [0, 0.5, 1], left_rotation: [0, 0, 0, 1], scale: [1, 2, 1], right_rotation: [0, 0, 0, 1]});
    expect(prepared(summon("minecraft:block_display", "{transformation:[2,0f,0f,1d,0f,2f,0f,2f,0f,0f,2f,3f,0f,0f,0f,1]}")).transformation)
      .toEqual({...identity, translation: [1, 2, 3], scale: [2, 2, 2]});
  });
  it.each([
    "{transformation:{left_rotation:{0:0f,1:0f,2:0f,3:1f},right_rotation:{0:0f,1:0f,2:0f,3:1f},scale:[2f,2f,2f],translation:{0:1f,1:2f,2:3f}}}",
    "{transformation:{translation:[1f,2f],scale:[2f,2f,2f]}}",
  ])("drops a transformation Java cannot decode to identity, keeping the summon: %s", snbt => {
    const ir = summon("minecraft:block_display", snbt);
    expect(displayRuntime.assess({status: "parsed", ir}).status).toBe("runtime");
    expect(prepared(ir).transformation).toEqual(identity);
  });
});
