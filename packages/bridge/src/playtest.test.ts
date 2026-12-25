import { expect, it } from "vitest";
import { bedrockButton, geyserBlockMapper, javaButton, toPlaytest } from "./playtest.ts";
import { loadScenarios } from "./scenario/load.ts";
import type { Scenario } from "./scenario/types.ts";

const base = (play: NonNullable<Scenario["play"]>): Scenario => ({
  id: "convert/x", description: "", setup: ["scoreboard objectives add t dummy"],
  actions: [{ commandBlocks: [{ pos: [2, -60, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "say a" }] }],
  play, observe: { scores: ["t"] }, requiredObservations: ["scores.t"],
});

it("turns redstone triggers into buttons and other play commands into a prep chain", () => {
  const p = toPlaytest(base([{ run: "summon minecraft:armor_stand 10 -60 4" }, { ticks: 2 }, { run: "setblock 2 -60 1 minecraft:redstone_block" }, { ticks: 5 }]));
  expect(p.steps.map((s) => [s.button.label, s.button.pos, s.button.facing])).toEqual([["準備", [0, -60, 1], "north"], ["実行1", [2, -60, 1], "north"]]);
  expect(p.steps.map((s) => s.ticks)).toEqual([5, 5]);
  expect(p.actions[1]).toEqual({ commandBlocks: [
    { pos: [0, -60, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "summon minecraft:armor_stand 10 -60 4" },
    { pos: [0, -60, 3], kind: "chain", facing: "south", alwaysActive: true, command: "scoreboard objectives setdisplay sidebar t" },
  ] });
  expect(p.actions.slice(2)).toEqual([
    { run: "setblock 0 -60 1 minecraft:stone_button[face=wall,facing=north,powered=false]" },
    { run: "setblock 2 -60 1 minecraft:stone_button[face=wall,facing=north,powered=false]" },
  ]);
  expect(p.buttonObserve).toEqual({ blocks: [{ from: [0, -60, 1] }, { from: [2, -60, 1] }] });
  expect(p.observe).toEqual({ scores: ["t"] });
  expect(p.requiredObservations).toEqual(["scores.t"]);
});

it("keeps test players and their required observations in the button map", () => {
  const scenario = {...base([{run: "setblock 2 -60 1 minecraft:redstone_block"}]), players: ["Probe"], observe: {players: ["Probe"], worldSpawn: true}, requiredObservations: ["players.Probe", "worldSpawn"]};
  const p = toPlaytest(scenario);
  expect(p.players).toEqual(["Probe"]);
  expect(p.observe).toEqual(scenario.observe);
  expect(p.requiredObservations).toEqual(scenario.requiredObservations);
});

it("waits after each button as long as the scenario waits after that trigger", () => {
  const blocks = { commandBlocks: [
    { pos: [2, -60, 2] as [number, number, number], kind: "impulse" as const, facing: "south" as const, alwaysActive: false, command: "say a" },
    { pos: [6, -60, 2] as [number, number, number], kind: "impulse" as const, facing: "south" as const, alwaysActive: false, command: "say b" },
  ] };
  const p = toPlaytest({ ...base([
    { run: "setblock 2 -60 1 minecraft:redstone_block" }, { ticks: 30 }, { ticks: 10 },
    { run: "setblock 6 -60 1 minecraft:redstone_block" },
  ]), actions: [blocks] });
  expect(p.steps.map((s) => [s.button.label, s.ticks])).toEqual([["準備", 5], ["実行1", 40], ["実行2", 5]]);
});

it("rejects play steps it cannot turn into buttons", () => {
  expect(() => toPlaytest(base([{ run: "say only" }]))).toThrow(/起動がない/);
  expect(() => toPlaytest(base([{ input: { player: "Probe", command: "trigger t" } }, { run: "setblock 2 -60 1 minecraft:redstone_block" }]))).toThrow(/プレイヤーの入力/);
  expect(() => toPlaytest(base([{ useOn: { player: "Probe", block: [2, -60, 1], face: "up" } }, { run: "setblock 2 -60 1 minecraft:redstone_block" }]))).toThrow(/右クリック/);
  expect(() => toPlaytest(base([{ run: "setblock 2 -60 1 minecraft:redstone_block" }, { run: "say late" }]))).toThrow(/起動の後/);
  // 隣にインパルスがない redstone_block は起動ではなく準備として扱い、起動がないので失敗する
  expect(() => toPlaytest(base([{ run: "setblock 9 -60 9 minecraft:redstone_block" }]))).toThrow(/起動がない/);
});

it("rejects a button that also powers a neighbouring impulse through the block it is on", () => {
  const at = (x: number) => ({ pos: [x, -60, 2] as [number, number, number], kind: "impulse" as const, facing: "south" as const, alwaysActive: false, command: "say a" });
  const scenario = (x: number): Scenario => ({ ...base([{ run: "setblock 2 -60 1 minecraft:redstone_block" }]), actions: [{ commandBlocks: [at(2), at(x)] }] });
  expect(() => toPlaytest(scenario(3))).toThrow(/別のインパルス（3 -60 2）/);
  expect(() => toPlaytest(scenario(4))).not.toThrow();
});

it("writes pressed and released buttons for both editions", () => {
  const wall = { label: "x", pos: [0, 0, 0] as [number, number, number], facing: "north" as const };
  expect(javaButton(wall, true)).toBe("minecraft:stone_button[face=wall,facing=north,powered=true]");
  expect(bedrockButton(wall, true)).toBe('stone_button ["facing_direction"=2,"button_pressed_bit"=true]');
  expect(javaButton({ ...wall, facing: "up" }, false)).toBe("minecraft:stone_button[face=floor,facing=north,powered=false]");
});

it("maps Bedrock states back to Java, listing every candidate when the table is ambiguous", () => {
  const row = (java: [string, Record<string, string>], bedrock: [string, Record<string, string | number | boolean>]) =>
    ({ java: { id: java[0], states: java[1] }, bedrock: { id: bedrock[0], states: bedrock[1] } });
  const map = geyserBlockMapper({ blocks: [
    row(["minecraft:stone_button", { face: "wall", facing: "north", powered: "false" }], ["minecraft:stone_button", { facing_direction: 2, button_pressed_bit: false }]),
    row(["minecraft:stone_button", { face: "floor", facing: "north", powered: "false" }], ["minecraft:stone_button", { facing_direction: 1, button_pressed_bit: false }]),
    row(["minecraft:stone_button", { face: "floor", facing: "east", powered: "false" }], ["minecraft:stone_button", { facing_direction: 1, button_pressed_bit: false }]),
  ] } as never);
  expect(map("minecraft:stone_button", { facing_direction: 2, button_pressed_bit: false })).toBe("minecraft:stone_button[face=wall,facing=north,powered=false]");
  expect(map("minecraft:stone_button", { facing_direction: 1, button_pressed_bit: false }))
    .toEqual(["minecraft:stone_button[face=floor,facing=east,powered=false]", "minecraft:stone_button[face=floor,facing=north,powered=false]"]);
  expect(map("minecraft:unknown", {})).toBeUndefined();
});

it("turns convert scenarios with player actions into playtests", () => {
  const converts = loadScenarios().filter((s) => s.play?.length && !s.bedrockRewrite && !s.play.some((a) => "input" in a || "useOn" in a));
  expect(converts.length).toBeGreaterThan(0);
  for (const s of converts) expect(toPlaytest(s).steps.length, s.id).toBeGreaterThan(0);
});
