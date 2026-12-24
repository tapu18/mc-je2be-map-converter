import { expect, it } from "vitest";
import type { CommandIR } from "../../command/parser.ts";
import { defaultExecutionContext, executeCommand, functionCall, RuntimeState } from "../../runtime/command.ts";
import type { RewardCall, RuntimeEntity } from "../../runtime/context.ts";
import { achieveAdvancements } from "./command.ts";
import { readAdvancementDefinition } from "./state.ts";

const player: RuntimeEntity = {id: "p", name: "Alice", type: "minecraft:player", tags: [], position: [1, 80, 2], rotation: [90, 0], dimension: "minecraft:overworld", eyeHeight: 1.62};
const native = (name: string): CommandIR => ({source: name, context: [], command: {name, nodes: []}});

/** The names of the native commands that ran, where `give` achieves `test:items` and its reward takes that back. */
function run(lines: string[], reward: string[], revoke = true): {trace: string[]; contexts: RewardCall["context"][]; result: unknown} {
  const trace: string[] = [], contexts: RewardCall["context"][] = [];
  let pending: RewardCall[] = [];
  const state: RuntimeState = new RuntimeState({
    entities: () => [player], readBlock: () => undefined,
    runNative: (command, context) => {
      trace.push(command.name);
      if (command.name === "reward") contexts.push(context);
      if (command.name === "give") pending.push(...achieveAdvancements(state, {trigger: "inventory_changed", player, inventory: []}));
      if (command.name === "reward" && revoke) state.advancements.change("Alice", "test:items", false);
      return {success: true, result: 7};
    },
    takeRewards: () => { const taken = pending; pending = []; return taken; },
  });
  state.advancements.setDefinitions(new Map([["test:items", readAdvancementDefinition({criteria: {a: {trigger: "inventory_changed"}}, rewards: {function: "test:reward"}})!]]));
  state.functions.set("test:reward", reward.map(native));
  state.functions.set("test:main", lines.map(native));
  return {trace, contexts, result: executeCommand(state, functionCall("test:main"))};
}

it("runs the reward of a command before the next line, as the player", () => {
  const {trace, contexts} = run(["give", "after"], ["reward"]);
  expect(trace).toEqual(["give", "reward", "after"]);
  expect(contexts).toEqual([expect.objectContaining({executor: "p", position: [1, 80, 2], rotation: [90, 0]})]);
});

it("runs each reward once, and again after the reward took the advancement back", () => {
  expect(run(["give", "give", "after"], ["reward"]).trace).toEqual(["give", "reward", "give", "reward", "after"]);
  expect(run(["give", "give", "after"], ["reward"], false).trace).toEqual(["give", "reward", "give", "after"]);
});

it("keeps the outcome of the command that achieved the advancement", () => {
  let taken = 0;
  const state: RuntimeState = new RuntimeState({entities: () => [], readBlock: () => undefined, runNative: () => ({success: true, result: 7}),
    takeRewards: () => taken++ ? [] : [{id: "test:none", context: defaultExecutionContext()}]});
  state.functions.set("test:none", []);
  expect(executeCommand(state, native("give"))).toEqual({success: true, result: 7});
  // Asked after the command and after the reward function.
  expect(taken).toBe(2);
});
