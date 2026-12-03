import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CommandParser, executeCommand, RuntimeState, toCommandIR, type CommandTreeNode, type RuntimeEntity } from "@je2be/core";
import { paths } from "./paths.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});

it("captures score holders before removing targets and keeps player names distinct from entity IDs", () => {
  let entities: RuntimeEntity[] = [
    {id: "uuid-stand", type: "minecraft:armor_stand", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 1},
    {id: "uuid-player", name: "Probe", type: "minecraft:player", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 1},
  ];
  const state = new RuntimeState({entities: () => entities, readBlock: () => undefined, runNative: () => {
    entities = [];
    return {success: true, result: 23};
  }});
  const run = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw Error(parsed.error.message);
    return executeCommand(state, toCommandIR(line, parsed.nodes));
  };
  run("scoreboard objectives add v dummy");
  expect(run("execute store result score @e v run say remove")).toEqual({success: true, result: 23});
  expect(Object.fromEntries(state.scores.objectives.get("v")!)).toEqual({"uuid-stand": 23, Probe: 23});
  for (const polarity of ["if", "unless"]) {
    expect(run(`execute ${polarity} score @s v matches 23`).success).toBe(false);
    expect(run(`execute ${polarity} score @e v matches 23`).success).toBe(false);
  }
  expect(state.scores.get("uuid-player", "v")).toBeUndefined();
});
