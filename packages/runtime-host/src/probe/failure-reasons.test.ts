import { expect, it } from "vitest";
import { failureCode } from "../diagnostics.ts";
import { failureReason, isFailureReason, reasonOrigins } from "./failure-reasons.ts";

const reason = (error: string, line = 1) => failureReason(failureCode(line, error), error);

it("maps runtime failures to fixed reasons (#1283)", () => {
  expect([
    "block position not loaded", "LocationInUnloadedChunkError: any text", "Error: the block of the item frame at 1 2 3 is not loaded",
    'no Java block mapping for minecraft:frame {"a":1}', "ambiguous Java block state for this condition", "no entity was found",
    "no player was found", "unknown objective", "unknown function", "nothing changed", "skipped: nothing changed",
    "host cannot read entity equipment", "unsupported execute step", "no BE command for this line: reason", "native command failed",
    "time budget exceeded", "the fill area is not loaded or is outside the world", "Error: NoAI: Bedrock rejected the movement",
    "Error: executor -123 is unavailable", "LocationOutOfWorldBoundariesError: any text",
  ].map(error => reason(error))).toEqual([
    "unloaded_position", "unloaded_position", "unloaded_position",
    "no_block_mapping", "ambiguous_block_state", "no_entity",
    "no_player", "unknown_objective", "unknown_function", "nothing_changed", "nothing_changed",
    "host_cannot_read", "unsupported", "no_be_command", "native_failed",
    "budget_exceeded", "unloaded_or_other", "bedrock_rejected",
    "entity_unavailable", "out_of_world",
  ]);
  expect([reason("missing macro argument 'a'", 0), reason("invalid function a:b line 3: text", 0)]).toEqual(["macro_arguments", "undecodable_line"]);
});

it("counts reasons outside the table as other, even when they quote a known one", () => {
  expect(["a new failure", "secret:id block position not loaded", "constructor", ""].map(error => reason(error))).toEqual(["other", "other", "other", "other"]);
});

it("names reasons with fixed words only", () => {
  for (const name of Object.keys(reasonOrigins)) expect(name).toMatch(/^[a-z_]+$/);
  expect([isFailureReason("other"), isFailureReason("toString"), isFailureReason("secret:id"), isFailureReason(undefined)]).toEqual([true, false, false, false]);
});
