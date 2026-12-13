import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { CommandParser, executeCommand, RuntimeState, runtimeCommandRejection, terminalRoute, toCommandIR, type CommandTreeNode, type ExecutionHost } from "@je2be/core";
import { paths } from "./paths.ts";

it("executes the score-operations scenario through CommandIR against Java's recorded state", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, { textFormat: "snbt" });
  const scenario = JSON.parse(readFileSync(new URL("../../../scenarios/datapack/score-operations.json", import.meta.url), "utf8"));
  const expected = JSON.parse(readFileSync(new URL("../../../scenarios/datapack/score-operations.java.json", import.meta.url), "utf8"));
  const state = new RuntimeState();
  const lines: string[] = [...scenario.setup, ...scenario.datapack.functions["m2:scores/operations"]];
  for (const line of lines) {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    const ir = toCommandIR(line, parsed.nodes);
    expect(ir.command, line).toBeDefined();
    expect(executeCommand(state, ir), line).toMatchObject({ success: true });
  }
  expect(Object.fromEntries(state.scores.objectives.get("arithmetic")!)).toEqual(expected.state.scores.arithmetic);
});

it("rejects unsupported score and storage forms before runtime dispatch", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const state = new RuntimeState();
  for (const line of ["scoreboard objectives add test health", "scoreboard players set @a test 1", "data get entity @s foo", "data modify storage test:x a set from entity @s foo"]) {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    // Entity NBT outside the virtual layer is rejected with its reason (#345).
    // An unsupported score form is not delegated to BE either (#771).
    const error = line.includes("entity") ? expect.stringMatching(/^unsupported entity NBT: entity NBT path foo is not supported/)
      : line.includes("health") ? "unsupported runtime command: scoreboard: unsupported score form: criterion health" : "unsupported command";
    expect(executeCommand(state, toCommandIR(line, parsed.nodes)), line).toMatchObject({success: false, error});
  }
  expect(state.scores.objectives.size).toBe(0);
  expect(state.storage.values.size).toBe(0);
});

it("fails unsupported runtime-owned forms instead of running them natively, and still delegates other commands (#771)", () => {
  const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});
  const ir = (line: string) => {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    return toCommandIR(line, parsed.nodes);
  };
  const runNative = vi.fn(() => ({success: true as const, result: 1}));
  const state = new RuntimeState();
  state.host = {runNative} as unknown as ExecutionHost;
  const rejected: [string, string][] = [
    ["scoreboard players reset * obj", "scoreboard: unsupported score form: holder * in players reset"],
    ["scoreboard players operation * obj = @s obj", "scoreboard: unsupported score form: holder * in players operation"],
    ["scoreboard players operation @s obj = * obj", "scoreboard: unsupported score form: holder * in players operation"],
    ["scoreboard objectives add obj dummy {selector:\"@p\"}", "scoreboard: unsupported score form: display name is not plain static text"],
    ["summon minecraft:block_display ~ ~ ~ {transformation:[1f,0f,0f,0f,0f,2f,0f,0f,0f,0f,1f,0f,0f,0f,0f,1f]}", "summon: Error: transformation: matrix decomposition supports positive uniform scale and translation only"],
  ];
  for (const [line, reason] of rejected) {
    expect(executeCommand(state, ir(line)), line).toEqual({success: false, error: `unsupported runtime command: ${reason}`});
    expect(runtimeCommandRejection(ir(line)), line).toBe(`unsupported runtime command: ${reason}`);
  }
  expect(runNative).not.toHaveBeenCalled();
  expect(state.scores.objectives.size).toBe(0);
  for (const line of ["tellraw @a \"hi\"", "kill @e", "summon minecraft:pig", "say hi"]) {
    expect(runtimeCommandRejection(ir(line)), line).toBeUndefined();
    expect(terminalRoute(ir(line)), line).toEqual({kind: "world"});
  }
});
