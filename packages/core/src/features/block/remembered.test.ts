import { expect, it } from "vitest";
import { facings, loadedFacing, lostFacingFilter, rememberedFacing, testsLostFacing, type BlockValue } from "./remembered.ts";

const block = (id: string, states: Record<string, string> = {}, more: Partial<BlockValue> = {}) =>
  ({kind: "block", id: `minecraft:${id}`, tag: false, states, ...more}) as BlockValue;

it("remembers the facing of buttons and levers only where Bedrock loses it (#1341)", () => {
  expect(rememberedFacing("minecraft:stone_button", {face: "floor", facing: "east"})).toBe("east");
  expect(rememberedFacing("minecraft:lever", {face: "ceiling"})).toBe("north");
  // Left out, `face` is `wall`, which Bedrock shows.
  for (const states of [{}, {facing: "east"}, {face: "wall", facing: "east"}]) expect(rememberedFacing("minecraft:stone_button", states)).toBeUndefined();
  expect(rememberedFacing("minecraft:grindstone", {face: "floor", facing: "east"})).toBeUndefined();
});

it("tells the conditions that need a remembered facing", () => {
  const button = {face: "floor", facing: "east"};
  expect(testsLostFacing(block("oak_button", button))).toBe(true);
  // Without a face the condition can meet a button on a floor.
  expect(testsLostFacing(block("oak_button", {facing: "east"}))).toBe(true);
  for (const other of [block("oak_button", {face: "floor"}), block("oak_button", {face: "wall", facing: "east"}), block("oak_door", {facing: "east"}), block("buttons", button, {tag: true})]) {
    expect(testsLostFacing(other)).toBe(false);
  }
  const command = (name: string, value: BlockValue) => ({name, nodes: [{kind: "argument", name: "filter", start: 0, end: 0, value}]}) as unknown as Parameters<typeof lostFacingFilter>[0];
  for (const name of ["fill", "clone"]) expect(lostFacingFilter(command(name, block("oak_button", button)))).toMatchObject({states: button});
  expect(lostFacingFilter(command("setblock", block("oak_button", button)))).toBeUndefined();
  expect(lostFacingFilter(command("fill", block("stone")))).toBeUndefined();
});

it("turns and mirrors facings with the structure", () => {
  const size = [3, 2, 5] as const, at = [0, 1, 4] as const;
  const load = (rotation: string, mirror = "none") => loadedFacing(size, at, "north", rotation, mirror);
  expect(load("0_degrees")).toEqual({at: [0, 1, 4], facing: "north"});
  expect(load("90_degrees")).toEqual({at: [0, 1, 0], facing: "east"});
  expect(load("180_degrees")).toEqual({at: [2, 1, 0], facing: "south"});
  expect(load("270_degrees")).toEqual({at: [4, 1, 2], facing: "west"});
  expect(load("0_degrees", "x")).toEqual({at: [0, 1, 0], facing: "south"});
  expect(load("0_degrees", "z")).toEqual({at: [2, 1, 4], facing: "north"});
  // Four quarter turns of one block visit each facing once.
  expect(new Set(["0", "90", "180", "270"].map(turn => load(`${turn}_degrees`).facing))).toEqual(new Set(facings));
});
