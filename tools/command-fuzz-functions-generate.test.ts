import { expect, it } from "vitest";
import { RCON_MAX_COMMAND_BYTES } from "../packages/bridge/src/rcon.ts";
import { wrapCall } from "./command-fuzz-functions-compare.ts";
import { FUEL, generateProgram, RESET } from "./command-fuzz-functions-generate.ts";

const programs = Array.from({ length: 400 }, (_, i) => generateProgram(1, i));
const lines = programs.flatMap(program => Object.values(program.functions).flat());

it("makes the same pack and commands from the same seed and index", () => {
  expect(Array.from({ length: 400 }, (_, i) => generateProgram(1, i))).toEqual(programs);
  // 列は番号だけで決まり、前の列を作らなくても再現できる。
  expect(generateProgram(1, 399)).toEqual(programs[399]);
  expect(generateProgram(2, 0)).not.toEqual(programs[0]);
});

it("keeps every command within one RCON packet", () => {
  const sizes = programs.flatMap(program => program.commands.map((command, step) => Buffer.byteLength(wrapCall(command, program.index, step))));
  expect(Math.max(...sizes)).toBeLessThanOrEqual(RCON_MAX_COMMAND_BYTES);
});

it("bounds recursion at the head of every function that can be called again", () => {
  for (const { index, functions } of programs) {
    expect(functions[RESET]).toContain(`scoreboard players set #fuel${index} f ${FUEL}`);
    for (const [name, body] of Object.entries(functions)) if (/^f\d$/.test(name)) {
      expect(body[0]).toBe(`scoreboard players remove #fuel${index} f 1`);
      expect(body[1]).toMatch(/^execute if score #fuel\d+ f matches \.\.-1 run return (?:0|1|fail)$/);
    }
  }
});

it("covers the control flow, macros and schedules", () => {
  const text = lines.join("\n");
  for (const pattern of [
    /^return -?\d+$/m, /^return fail$/m, /return run function /, /return run return run /, /if function \S+ run /, /unless function #\S+ /,
    /store result score \S+ f run function /, /store success storage \S+ \S+ \w+ \S+ run function /,
    /^\$return \$\(/m, /^\$function \S+\$\(f\)/m, /^\$data modify storage .*"\$\(s\)"/m, /function \S+ with storage \S+ args/, /function \S+ \{n:/,
    /schedule function \S+ \S+ append/, /schedule function \S+ \S+ replace/, /schedule clear /,
  ]) expect(text).toMatch(pattern);
  expect(new Set(programs.map(program => program.kind))).toEqual(new Set(["control", "macro", "schedule"]));
  // 足りない引数と、空白・引用符の入った引数
  const calls = programs.flatMap(program => program.commands).filter(command => / \{/.test(command));
  expect(calls.some(command => !command.includes("n:"))).toBe(true);
  expect(calls.some(command => /s:"[^"]* [^"]*"/.test(command))).toBe(true);
  expect(calls.some(command => command.includes('\\"'))).toBe(true);
});
