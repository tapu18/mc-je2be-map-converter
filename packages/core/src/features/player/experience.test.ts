import { expect, it } from "vitest";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { RuntimeState, evaluatesInRuntime, executeCommand } from "../../runtime/command.ts";
import type { RuntimeEntity } from "../../runtime/context.ts";
import { bedrockMaxLevel, givePoints, javaPoints, pointsToNextLevel, progressOf, type JavaExperience } from "./experience.ts";

const literal = (name: string): ParsedNode => ({kind: "literal", name, start: 0, end: 0});
const argument = (name: string, value: unknown): ParsedNode => ({kind: "argument", name, start: 0, end: 0, value} as ParsedNode);
const target = (value: string) => argument("target", value.startsWith("@")
  ? {kind: "selector", selector: {variable: value.slice(1), arguments: []}} : {kind: "name", value});
const line = (action: string, who: string, amount?: number | string, unit?: string): CommandIR => ({source: "experience", context: [], command: {name: "experience", nodes: [
  literal(action), target(who), ...(typeof amount === "number" ? [argument("amount", {kind: "number", value: amount})] : amount ? [literal(amount)] : []), ...(unit ? [literal(unit)] : []),
]}});

function world(names: string[], extra: RuntimeEntity[] = []) {
  const held = new Map(names.map(name => [name, {level: 0, points: 0}]));
  const players: RuntimeEntity[] = names.map(name => ({id: name, name, type: "minecraft:player", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 1.62}));
  const state = new RuntimeState({
    entities: () => [...players, ...extra], readBlock: () => undefined,
    readExperience: id => held.get(id),
    writeExperience: (id, level, points) => { held.set(id, {level, points}); return {success: true, result: 1}; },
  });
  return {run: (ir: CommandIR, executor?: string) => executeCommand(state, ir, undefined, {position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld", ...(executor && {executor})}), held};
}

it("computes Java's float progress, which the recorded scenarios show (scenarios/convert/player-experience.java.json)", () => {
  const {run, held} = world(["Keep", "NegPoints", "ZeroLevels", "Points"]);
  run(line("set", "Keep", 5, "levels")); run(line("add", "Keep", 6, "points")); run(line("set", "Keep", 2, "levels"));
  run(line("add", "NegPoints", 3, "levels")); run(line("add", "NegPoints", 2, "points")); run(line("add", "NegPoints", -20, "points"));
  run(line("add", "ZeroLevels", 3, "levels")); run(line("add", "ZeroLevels", 4, "points")); run(line("set", "ZeroLevels", 0, "levels"));
  run(line("add", "Points", 12));
  expect(Object.fromEntries(held)).toEqual({Keep: {level: 2, points: 3}, NegPoints: {level: 1, points: 1}, ZeroLevels: {level: 0, points: 2}, Points: {level: 1, points: 5}});
});

it("keeps the progress it computed while Bedrock still shows what it wrote", () => {
  const {run, held} = world(["D"]);
  for (const ir of [line("add", "D", 20, "levels"), line("add", "D", 3, "points"), line("set", "D", 2, "levels"), line("set", "D", 20, "levels")]) run(ir);
  expect(held.get("D")).toEqual({level: 20, points: 3});
  expect(run(line("query", "D", "points"))).toEqual({success: true, result: 3});
});

it("returns Java's results: the targets changed, the queried value, and failures", () => {
  const {run, held} = world(["Low", "High"]);
  run(line("add", "High", 10, "levels"));
  expect(run(line("set", "@a", 10, "points"))).toEqual({success: true, result: 1});
  expect(run(line("set", "Low", 7, "points"))).toMatchObject({success: false});
  expect(run(line("add", "@a", -5, "points"))).toEqual({success: true, result: 2});
  expect(run(line("query", "High", "levels"))).toEqual({success: true, result: 10});
  expect(run(line("query", "High", "points"))).toEqual({success: true, result: 5});
  expect(run(line("query", "Nobody", "points"))).toMatchObject({success: false, error: "no player was found"});
  expect(run(line("query", "@a", "levels"))).toMatchObject({success: false});
  expect(held.get("Low")).toEqual({level: 0, points: 0});
});

it("fails beyond Bedrock's highest level without writing", () => {
  const {run, held} = world(["E"]);
  expect(run(line("set", "E", bedrockMaxLevel, "levels"))).toEqual({success: true, result: 1});
  expect(run(line("set", "E", bedrockMaxLevel + 1, "levels"))).toMatchObject({success: false, error: expect.stringMatching(/^unsupported experience/)});
  expect(held.get("E")).toEqual({level: bedrockMaxLevel, points: 0});
});

it("selects only players, and the executor only when it is one", () => {
  const cow: RuntimeEntity = {id: "cow", type: "minecraft:cow", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 1};
  const {run} = world(["P"], [cow]);
  expect(run(line("add", "@s", 1, "levels"), "cow")).toMatchObject({success: false});
  expect(run(line("add", "@s", 1, "levels"), "P")).toEqual({success: true, result: 1});
});

it("runs every form in the runtime, and needs a host that keeps experience", () => {
  for (const ir of [line("add", "P", 1), line("set", "P", 1, "levels"), line("query", "P", "levels")]) expect(evaluatesInRuntime(ir)).toBe(true);
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined});
  expect(executeCommand(state, line("add", "P", 1))).toMatchObject({success: false, error: expect.stringMatching(/^unsupported experience/)});
});

it("reads Bedrock's points back as the same Java points", () => {
  for (const level of [0, 8, 15, 29, 30, 100, 2000]) for (let points = 0; points < pointsToNextLevel(level); points++) {
    expect(javaPoints({level, progress: progressOf({level, points})})).toBe(points);
  }
});

it("takes levels away with negative points and stops at nothing", () => {
  const state: JavaExperience = {level: 1, progress: 0};
  givePoints(state, -100);
  expect(state).toEqual({level: 0, progress: 0});
});
