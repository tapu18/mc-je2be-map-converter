import { expect, it } from "vitest";
import { Diagnostics, failureCode } from "./diagnostics.ts";

const at = (line: number, id = "test:f") => ({function: id, line});

it("classifies core failures (#905)", () => {
  expect([
    failureCode(0, "missing macro argument 'a'"), failureCode(1, "no BE command for this line: reason"),
    failureCode(1, "unsupported execute step"), failureCode(1, "skipped: unsupported entity NBT"),
    failureCode(1, "native command failed"), failureCode(1, 'Error occurred with parsing command params: Syntax error: Unexpected "x"'),
    failureCode(1, "time budget exceeded"), failureCode(1, "unknown function"), failureCode(1, "nothing changed"),
  ]).toEqual(["FUNCTION_PREPARATION", "NO_BE_COMMAND", "UNSUPPORTED", "UNSUPPORTED", "NATIVE_FAILED", "NATIVE_SYNTAX",
    "BUDGET_EXCEEDED", "UNKNOWN_FUNCTION", "COMMAND_FAILED"]);
});

it("reports conversion failures once per line and ordinary failures only in the detailed mode", () => {
  const warnings: string[] = [];
  const diagnostics = new Diagnostics(message => warnings.push(message));
  const fail = () => {
    diagnostics.report("UNSUPPORTED", at(4), "item modify x", "unsupported: item modify");
    diagnostics.report("NATIVE_FAILED", at(5), "kill @e[tag=none]", "native command failed");
    diagnostics.report("NO_BE_COMMAND", undefined, "particle x");
  };
  fail(); fail();
  const conversion = ["[je2be] UNSUPPORTED function test:f line 4: item modify x (unsupported: item modify)", "[je2be] NO_BE_COMMAND command: particle x"];
  expect(warnings.splice(0)).toEqual(conversion);
  // Turning the mode on reports earlier lines again.
  diagnostics.setDetailed(true);
  fail(); fail();
  expect(warnings.splice(0)).toEqual([conversion[0], "[je2be] NATIVE_FAILED function test:f line 5: kill @e[tag=none] (native command failed)", conversion[1]]);
  diagnostics.setDetailed(false);
  diagnostics.report("NATIVE_FAILED", at(6), "kill @e[tag=other]", "native command failed");
  expect(warnings).toEqual([]);
});

it("bounds the reasons reported for a function that cannot be prepared", () => {
  const warnings: string[] = [];
  const diagnostics = new Diagnostics(message => warnings.push(message));
  for (let i = 0; i < 20; i++) diagnostics.report("FUNCTION_PREPARATION", at(0), undefined, `invalid macro argument ${i % 10}`);
  expect(warnings).toHaveLength(5);
  expect(warnings[0]).toBe("[je2be] FUNCTION_PREPARATION function test:f: invalid macro argument 0");
});

it("writes a free-form line once per place until the detailed mode starts over (#959)", () => {
  const warnings: string[] = [];
  const diagnostics = new Diagnostics(message => warnings.push(message));
  for (let tick = 0; tick < 3; tick++) {
    diagnostics.once("deferred say a: failed", "[je2be] deferred say a: failed");
    diagnostics.once("deferred say a: other", "[je2be] deferred say a: other");
  }
  expect(warnings.splice(0)).toEqual(["[je2be] deferred say a: failed", "[je2be] deferred say a: other"]);
  diagnostics.setDetailed(true);
  diagnostics.once("deferred say a: failed", "[je2be] deferred say a: failed");
  expect(warnings).toEqual(["[je2be] deferred say a: failed"]);
});
