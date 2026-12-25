import { describe, expect, it } from "vitest";
import type { EntitySelector } from "../../command/arguments.ts";
import { parseSnbt } from "../../command/snbt.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { matchesEntityNbt, unsupportedSelectorNbt } from "./selector.ts";

const snbt = (text: string) => parseSnbt(text) as NbtCompound;
const selector = (variable: string, text: string, type?: string): EntitySelector => ({variable, arguments: [
  ...(type ? [{key: "type", value: {kind: "resource" as const, id: type, tag: false}, negated: false}] : []),
  {key: "nbt", value: {kind: "nbt", value: snbt(text)}, negated: false},
]});
const entity = (type: string): RuntimeEntity => ({id: "1", type, tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 0});

describe("carried items in nbt= (#893)", () => {
  it("accepts player fields and names the part it cannot read", () => {
    for (const text of ["{Inventory:[]}", '{Inventory:[{Slot:0b,id:"a",count:1,components:{"minecraft:custom_data":{a:1}}}]}',
      "{equipment:{}}", '{equipment:{feet:{id:"a"},offhand:{}}}', "{Inventory:{}}"]) {
      for (const variable of ["a", "p", "r", "s"]) expect(unsupportedSelectorNbt(selector(variable, text)), text).toBeUndefined();
      expect(unsupportedSelectorNbt(selector("e", text, "minecraft:player")), text).toBeUndefined();
    }
    for (const [variable, text, reason] of [
      ["e", "{Inventory:[]}", "Inventory of entities other than players"], ["n", "{equipment:{}}", "equipment of entities other than players"],
      ["a", "{equipment:{body:{}}}", "equipment.body"], ["a", "{equipment:{feet:{Slot:0b}}}", "equipment.feet.Slot"],
      ["a", "{SelectedItem:{Slot:0b}}", "SelectedItem.Slot"], ["a", '{Inventory:[{id:"a"},{tag:{a:1}}]}', "Inventory.tag"],
      ["a", '{Inventory:[{components:{"minecraft:lore":[]}}]}', "Inventory.components"], ["a", "{EnderItems:[]}", "EnderItems"],
    ] as const) expect(unsupportedSelectorNbt(selector(variable, text)), text).toContain(`nbt= cannot read ${reason}`);
  });
  it("reports other entities at run time instead of treating them as a mismatch", () => {
    expect(matchesEntityNbt(undefined, entity("minecraft:villager"), snbt("{Inventory:[]}"))).toContain("Inventory of minecraft:villager");
    expect(matchesEntityNbt(undefined, entity("minecraft:villager"), snbt("{SelectedItem:{}}"))).toBe(false);
    expect(matchesEntityNbt(undefined, entity("minecraft:player"), snbt("{Inventory:[{}]}"))).toContain("host cannot read item fields");
  });
});

describe("marker data, falling blocks and effects in nbt= (#1423)", () => {
  const host = (members: Partial<ExecutionHost>): ExecutionHost => ({entities: () => [], readBlock: () => undefined, ...members});
  const reason = (text: string) => unsupportedSelectorNbt(selector("e", text));
  it("names the part it cannot read", () => {
    for (const text of ["{data:{a:1b}}", '{BlockState:"minecraft:sand"}', '{BlockState:{id:"a",properties:{b:"c"}}}', '{active_effects:[{id:"minecraft:speed"},{id:"minecraft:levitation"}]}',
      '{active_effects:[{id:"levitation"}]}']) expect(reason(text), text).toBeUndefined();
    for (const [text, part] of [
      ['{BlockState:{Name:"minecraft:sand"}}', "BlockState.Name"], ["{active_effects:[]}", "empty active_effects"], ["{active_effects:[{amplifier:1b}]}", "anything but the id"],
      ['{active_effects:[{id:"minecraft:speed",amplifier:1b}]}', "anything but the id"], ['{active_effects:[{id:"minecraft:glowing"}]}', "no Bedrock effect for minecraft:glowing"],
      ['{active_effects:[{id:"minecraft:speed"},{id:"minecraft:speed"}]}', "twice"],
    ] as const) expect(reason(text), text).toContain(part);
  });
  it("compares the block of a falling block, and fails where it is not known", () => {
    const test = (block: ReturnType<NonNullable<ExecutionHost["readFallingBlock"]>>, text: string) =>
      matchesEntityNbt(host({readFallingBlock: () => block}), entity("minecraft:falling_block"), snbt(text));
    expect(test({id: "minecraft:sand"}, '{BlockState:"minecraft:sand"}')).toBe(true);
    expect(test({id: "minecraft:sand"}, '{BlockState:{id:"minecraft:sand"}}')).toBe(false);
    expect(test({id: "minecraft:oak_log", properties: {axis: "x"}}, '{BlockState:{id:"minecraft:oak_log",properties:{axis:"x"}}}')).toBe(true);
    expect(test({id: "minecraft:oak_log", properties: {axis: "x"}}, '{BlockState:{id:"minecraft:oak_log",properties:{axis:"y"}}}')).toBe(false);
    expect(test({id: "minecraft:anvil", partial: true}, '{BlockState:"minecraft:sand"}')).toBe(false);
    expect(test({id: "minecraft:anvil", partial: true}, '{BlockState:{id:"minecraft:anvil"}}')).toContain("states of the falling minecraft:anvil are not known");
    expect(test({error: "unknown block"}, '{BlockState:"minecraft:sand"}')).toBe("unknown block");
    expect(matchesEntityNbt(undefined, entity("minecraft:pig"), snbt('{BlockState:"minecraft:sand"}'))).toBe(false);
  });
  it("tests every effect, and reports one it cannot read", () => {
    const effects = host({readEntityEffect: (_, effect) => effect === "minecraft:speed" ? {effect: {amplifier: 0, duration: 1}} : effect === "minecraft:wither" ? undefined : {}});
    const test = (text: string) => matchesEntityNbt(effects, entity("minecraft:pig"), snbt(text));
    expect(test('{active_effects:[{id:"minecraft:speed"}]}')).toBe(true);
    expect(test('{active_effects:[{id:"minecraft:speed"},{id:"minecraft:levitation"}]}')).toBe(false);
    expect(test('{active_effects:[{id:"speed"}]}')).toBe(false);
    expect(test('{active_effects:[{id:"minecraft:wither"}]}')).toContain("active_effects minecraft:wither is unavailable");
  });
  it("treats empty data as absent, like Java 26.3", () => {
    const test = (data: string, text: string) => matchesEntityNbt(host({readEntityField: () => ({value: snbt(data)})}), entity("minecraft:marker"), snbt(text));
    expect(test("{a:1b,b:2}", "{data:{a:1b}}")).toBe(true);
    expect(test("{a:1b}", "{data:{a:1}}")).toBe(false);
    expect(test("{}", "{data:{}}")).toBe(false);
  });
});

it("compares the number of Inventory stacks as the Java version of the condition does (#1480)", () => {
  const inventory = snbt('{Inventory:[{Slot:3b,id:"minecraft:apple",count:1}]}');
  const carrying = {readEntityItemNbt: (_id, path) => ({ok: true, values: getNbtPath(inventory, path)})} as Partial<ExecutionHost> as ExecutionHost;
  const test = (text: string, looseLists?: true) => matchesEntityNbt(carrying, entity("minecraft:player"), snbt(text), looseLists);
  const longer = '{Inventory:[{Slot:3b},{id:"minecraft:apple"}]}';
  expect(test(longer)).toBe(false);
  expect(test(longer, true)).toBe(true);
  expect(test('{Inventory:[{Slot:3b},{id:"minecraft:stick"}]}', true)).toBe(false);
  expect(test("{Inventory:[{Slot:3b}]}")).toBe(true);
});
