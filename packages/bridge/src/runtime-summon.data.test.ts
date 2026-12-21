import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { CommandParser, executeCommand, executeSummonWarnings, RuntimeState, toCommandIR, runtimeFamilies, type CommandTreeNode, type ExecutionHost } from "@je2be/core";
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
  for (const type of ['item']) expect(assess(`summon ${type} ~ ~ ~ {Tags:["a"]}`).some(r => r.status === "runtime")).toBe(false);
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

describe("execute summon (#963)", () => {
  type Member = "summonEntity" | "summonMarker" | "summonInteraction" | "summonDisplay";
  const setup = (member: Member, result: object = {success: true, result: 1, entity: "new"}) => {
    const summon = vi.fn((..._args: unknown[]) => result), runNative = vi.fn((..._args: unknown[]) => ({success: true, result: 1} as const));
    const state = new RuntimeState({entities: () => [], readBlock: () => undefined, runNative, [member]: summon} as unknown as ExecutionHost);
    state.scores.addObjective("t");
    state.scores.set("#stored", "t", 9);
    return {state, summon, runNative};
  };
  it.each([
    ["marker", "summonMarker", []], ["minecraft:interaction", "summonInteraction", []], ["text_display", "summonDisplay", ["minecraft:text_display"]],
    ["end_crystal", "summonEntity", [{type: "ender_crystal", tags: [], rotation: [0, 0], state: {}, natural: true}]],
  ] as const)("summons %s at the position and changes only the executor", (type, member, args) => {
    const {state, summon, runNative} = setup(member);
    expect(executeCommand(state, parse(`execute in the_nether positioned 8.5 60 9.5 rotated 90 20 anchored eyes summon ${type} run say hi`))).toEqual({success: true, result: 1});
    expect(summon).toHaveBeenCalledOnce();
    expect(summon.mock.calls[0]!.slice(0, 2)).toEqual(["minecraft:the_nether", [8.5, 60, 9.5]]);
    if (args.length) expect(summon.mock.calls[0]!.slice(2)).toEqual(expect.arrayContaining([...args]));
    expect(runNative.mock.calls[0]![1]).toEqual({executor: "new", position: [8.5, 60, 9.5], rotation: [90, 20], anchor: "eyes", dimension: "minecraft:the_nether"});
  });
  it("runs nothing and leaves the stores alone when the host cannot summon", () => {
    const {state, runNative} = setup("summonEntity", {success: false, error: "summon failed"});
    expect(executeCommand(state, parse("execute store success score #stored t summon zombie run say hi"))).toEqual({success: false, error: "summon failed"});
    expect(runNative).not.toHaveBeenCalled();
    expect(state.scores.get("#stored", "t")).toBe(9);
  });
  it.each([["item", "BE で召喚できない種類"], ["mannequin", "BE に対応のない召喚エンティティ"]])("fails %s with a reason before any step runs", (type, reason) => {
    const {state, summon} = setup("summonMarker");
    expect(executeCommand(state, parse(`execute summon marker summon ${type} run say hi`))).toEqual({success: false, error: `unsupported execute step: execute summon minecraft:${type} (${reason})`});
    expect(summon).not.toHaveBeenCalled();
  });
  it("names what the substitutes do not reproduce, once per line and through return run", () => {
    expect(executeSummonWarnings(parse("execute summon marker summon cow run say hi"))).toEqual([]);
    expect(executeSummonWarnings(parse("return run execute summon interaction summon interaction run say hi"))).toEqual([expect.stringMatching(/^summon NBT 未対応キー: response/)]);
    expect(executeSummonWarnings(parse("execute summon text_display run say hi"))).toHaveLength(2);
  });
});
