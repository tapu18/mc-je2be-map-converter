import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CommandParser, executeCommand, RuntimeState, toCommandIR, runtimeFamilies, summonStructures, type CommandTreeNode, type SummonInitial } from "@je2be/core";
import { paths } from "./paths.ts";
const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
const parse = (source: string) => {
  const parsed = parser.parse(source);
  if (!parsed.ok) throw Error(parsed.error.message);
  return toCommandIR(source, parsed.nodes);
};
it("resolves Java-centered and relative positions, deduplicates tags, and returns the host outcome", () => {
  const summonEntity = vi.fn(() => ({success: true, result: 1} as const));
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined, summonEntity});
  const ir = parse('execute positioned 8 -60 9 run summon end_crystal ~1 ~ ~ {Tags:["a","a","日本語"],Rotation:[90f,-30f]}');
  expect(executeCommand(state, ir)).toEqual({success: true, result: 1});
  expect(summonEntity).toHaveBeenCalledWith("minecraft:overworld", [9.5, -60, 9.5], expect.objectContaining({type: "ender_crystal", tags: ["a", "日本語"], rotation: [90, -30]}));
});
it.each(['{Tags:[1]}', '{Tags:[""]}', `{Tags:["${"a".repeat(256)}"]}`, '{Rotation:[1f]}', '{Rotation:["a","b"]}'])("rejects unsupported NBT values before spawning: %s", nbt => {
  const summonEntity = vi.fn();
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined, summonEntity});
  expect(executeCommand(state, parse(`summon armor_stand ~ ~ ~ ${nbt}`)).success).toBe(false);
  expect(summonEntity).not.toHaveBeenCalled();
});
it("reports omitted keys and leaves unsummonable types outside this implementation", () => {
  const assess = (source: string) => runtimeFamilies.map(f => f.assess({status: "parsed", ir: parse(source)}));
  expect(assess('summon armor_stand ~ ~ ~ {Tags:["a"],Silent:1b,Passengers:[]}')).toContainEqual(expect.objectContaining({status: "runtime", warnings: [expect.stringContaining('Silent: there is no generic setter for entity sounds'), expect.stringContaining('Passengers (no initial-state mapping)')]}));
  for (const type of ["fireball", "falling_block", "illusioner"]) expect(assess(`summon ${type} ~ ~ ~ {Tags:["a"]}`).some(r => r.status === "runtime")).toBe(false);
});

describe("types that Bedrock's summon refuses (#964)", () => {
  const summoned = (source: string) => {
    const summonEntity = vi.fn(() => ({success: true, result: 1} as const));
    const outcome = executeCommand(new RuntimeState({entities: () => [], readBlock: () => undefined, summonEntity}), parse(source));
    return {outcome, initial: (summonEntity.mock.calls as unknown[][])[0]?.[2] as SummonInitial | undefined};
  };
  const warnings = (source: string) => runtimeFamilies.map(f => f.assess({status: "parsed", ir: parse(source)})).find(r => r.status === "runtime")?.warnings;

  it("passes a dropped item with its stack, motion and delays", () => {
    const source = 'summon item ~ ~ ~ {Tags:["a"],Item:{id:"minecraft:stick",count:3},Motion:[0d,0.5d,11d],NoGravity:1b,PickupDelay:40s,Age:-32768s}';
    expect(summoned(source).initial).toMatchObject({type: "item", tags: ["a"], special: {kind: "item", stack: {id: "minecraft:stick", amount: 3}, motion: [0, 0.5, 0], noGravity: true}});
    expect(warnings(source)).toEqual([]);
  });
  it("accepts an item without a stack, like Java", () => {
    expect(summoned("summon item ~ ~ ~")).toMatchObject({outcome: {success: true}, initial: {special: {kind: "item"}}});
    expect(summoned("summon item ~ ~ ~").initial?.special).not.toHaveProperty("stack");
  });
  it("uses Java's defaults for paintings and refuses unknown variants", () => {
    expect(summoned("summon painting ~ ~ ~").initial?.special).toEqual({kind: "painting", variant: "minecraft:alban", facing: 0});
    expect(summoned('summon painting ~ ~ ~ {variant:"demo:own"}')).toMatchObject({outcome: {success: false}, initial: undefined});
  });
  it("reads the fields and effects of a cloud", () => {
    expect(summoned("summon area_effect_cloud ~ ~ ~").initial?.special).toMatchObject({kind: "cloud", cloud: {age: 0, duration: -1, wait: 20, radius: 3, reapply: 20, effects: []}});
    const source = 'summon area_effect_cloud ~ ~ ~ {Duration:6,WaitTime:0,Radius:1f,potion_contents:{custom_effects:[{id:"minecraft:levitation",amplifier:3b,duration:7}]}}';
    expect(summoned(source).initial?.special).toMatchObject({cloud: {duration: 6, wait: 0, radius: 1, effects: [{type: "levitation", amplifier: 3, duration: 7, showParticles: true}]}});
    expect(warnings(source)).toEqual([expect.stringMatching(/^summon NBT 近似キー: Radius /)]);
  });
  it("warns about the wood of a boat other than oak", () => {
    expect(summoned('summon birch_chest_boat ~ ~ ~ {Tags:["a"]}').initial).toMatchObject({type: "chest_boat"});
    expect(warnings('summon birch_boat ~ ~ ~ {Tags:["a"]}')).toEqual([expect.stringContaining("オークのボート")]);
    expect(warnings('summon oak_boat ~ ~ ~ {Tags:["a"]}')).toEqual([]);
  });
  it("ships only the structures that the commands need", () => {
    const names = (text: string) => summonStructures(text).map(([name]) => name);
    expect(names("summon pig\nsummon item ~ ~ ~")).toEqual([]);
    expect(names("summon minecraft:trident ~ ~ ~")).toEqual(["je2be:summon_thrown_trident"]);
    expect(names("$summon $(type) ~ ~ ~")).toEqual(expect.arrayContaining([...names("summon painting"), ...names("summon area_effect_cloud")]));
  });
});

it("shares static name, invisibility, persistence and health preparation with placement", () => {
  const summonEntity = vi.fn(() => ({success: true, result: 1} as const));
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined, summonEntity});
  expect(executeCommand(state, parse('summon armor_stand ~ ~ ~ {CustomName:{text:"Named",color:"gold"},Invisible:1b,PersistenceRequired:1b,Health:8f}')).success).toBe(true);
  expect(summonEntity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({state: {
    name: {display: "§6Named", stored: expect.any(String)}, invisible: true, persistent: true, health: 8,
  }}));
});

it("passes summon equipment to the host without an omitted-key warning (#671)", () => {
  const source = 'summon armor_stand ~ ~ ~ {Tags:["g"],equipment:{head:{id:"minecraft:diamond_helmet",count:1}}}';
  expect(runtimeFamilies.map(f => f.assess({status: "parsed", ir: parse(source)}))).toContainEqual(expect.objectContaining({status: "runtime", warnings: []}));
  const summonEntity = vi.fn(() => ({success: true, result: 1} as const));
  expect(executeCommand(new RuntimeState({entities: () => [], readBlock: () => undefined, summonEntity}), parse(source)).success).toBe(true);
  expect(summonEntity).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({state: {
    equipment: [{slot: "Head", type: "minecraft:diamond_helmet", count: 1}],
  }}));
});
