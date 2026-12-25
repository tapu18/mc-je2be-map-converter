// #1341: conditions on the facing of buttons and levers on floors and ceilings, with the real Java grammar.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  CommandParser, losesFacing, lostStateWarnings, MappingLookup, nativeCommandLines, rememberedFacing, rewriteCommand, rewriteNativeCommand, toCommandIR, type BlockMapping, type CommandTreeNode,
} from "@je2be/core";
import { loadBlockDefaults } from "@je2be/converter";
import { paths } from "./paths.ts";

const row = (id: string, states: Record<string, string>, be: BlockMapping["bedrock"]["states"]): BlockMapping =>
  ({java: {id: `minecraft:${id}`, states}, bedrock: {id: `minecraft:${id}`, states: be}});
const horizontal = ["north", "south", "west", "east"], walls: Record<string, number> = {north: 2, south: 3, west: 4, east: 5};
// The check job has no Geyser table; these rows have its shape.
const ctx = {
  parser: new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt", version: "26.3"}),
  blockDefaults: loadBlockDefaults(paths.blocksReport),
  mappings: new MappingLookup({schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}}, items: [], blocks: [
    row("stone", {}, {}),
    ...["floor", "wall", "ceiling"].flatMap(face => horizontal.flatMap(facing => ["true", "false"].map(powered => row("stone_button", {face, facing, powered},
      {button_pressed_bit: powered === "true", facing_direction: face === "floor" ? 1 : face === "ceiling" ? 0 : walls[facing]!})))),
    ...["single", "left", "right"].map(type => row("chest", {type}, {})),
    ...["normal", "sticky"].flatMap(type => ["true", "false"].map(short => row("piston_head", {type, short}, {sticky: type === "sticky"}))),
  ]}),
};
const lines = (source: string) => {
  const result = rewriteNativeCommand(source, ctx);
  if (!("command" in result)) throw Error(JSON.stringify(result));
  return nativeCommandLines(result.command);
};

it("has Java's default states for the blocks it remembers", () => {
  const blocks = JSON.parse(readFileSync(paths.blocksReport, "utf8")) as Record<string, {properties?: Record<string, string[]>; states: {default?: true; properties?: Record<string, string>}[]}>;
  const ids = Object.keys(blocks).filter(losesFacing);
  expect(ids).toContain("minecraft:lever");
  expect(ids.length).toBeGreaterThan(10);
  for (const id of ids) {
    expect(blocks[id]!.properties, id).toMatchObject({face: ["floor", "wall", "ceiling"], facing: horizontal});
    expect(blocks[id]!.states.find(state => state.default)?.properties, id).toMatchObject({face: "wall", facing: "north"});
    expect(rememberedFacing(id, {}), id).toBeUndefined();
  }
});

it("lets the runtime select by the facing, and never a command block that Bedrock runs", () => {
  for (const command of ["fill 0 0 0 1 0 0 stone replace stone_button[face=floor,facing=south]", "clone 0 0 0 1 0 0 5 0 0 filtered stone_button[face=ceiling,facing=east]"]) {
    expect(rewriteCommand(command, ctx), command).toMatchObject({status: "unsupported"});
    const [line, ...rest] = lines(command);
    expect(rest, command).toEqual([]);
    // The runtime tests the facing itself, so the Bedrock command names the type alone.
    expect(line, command).toMatch(/ (?:replace|filtered normal) minecraft:stone_button$/);
  }
  // Bedrock keeps the facing on walls.
  expect(rewriteCommand("fill 0 0 0 1 0 0 stone replace stone_button[face=wall,facing=south,powered=false]", ctx)).toMatchObject({status: "rewritten"});
});

it("reports conditions on other states that Bedrock loses", () => {
  const warnings = (source: string) => {
    const parsed = ctx.parser.parse(source);
    if (!parsed.ok) throw Error(parsed.error.message);
    return lostStateWarnings(toCommandIR(source, parsed.nodes), ctx.mappings);
  };
  expect(warnings("execute if block 0 0 0 chest[type=left] run say a")).toEqual(["ambiguous block state: minecraft:chest (type)"]);
  expect(warnings("execute unless block 0 0 0 piston_head[type=sticky,short=true] run say a")).toEqual(["ambiguous block state: minecraft:piston_head (short)"]);
  for (const condition of ["piston_head[short=false]", "piston_head[type=sticky,short=false]", "piston_head[type=sticky]", "piston_head", "stone_button[face=floor,facing=south]", "stone_button[face=wall,facing=south]", "stone"]) {
    expect(warnings(`execute if block 0 0 0 ${condition} run say a`), condition).toEqual([]);
  }
});
