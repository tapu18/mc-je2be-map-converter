import { expect, it } from "vitest";
import { RCON_MAX_COMMAND_BYTES } from "../packages/bridge/src/rcon.ts";
import { generateSequence } from "./command-fuzz-generate.ts";

const sequences = Array.from({ length: 300 }, (_, i) => generateSequence(1, i));

it("makes the same sequence from the same seed and index", () => {
  expect(Array.from({ length: 300 }, (_, i) => generateSequence(1, i))).toEqual(sequences);
  // 列は番号だけで決まり、前の列を作らなくても再現できる。
  expect(generateSequence(1, 299)).toEqual(sequences[299]);
  expect(generateSequence(2, 0)).not.toEqual(sequences[0]);
});

it("keeps every command within one RCON packet", () => {
  const sizes = sequences.flatMap(sequence => sequence.steps.map(step => Buffer.byteLength(step.wrapped)));
  expect(sizes).toHaveLength(300 * 12);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(RCON_MAX_COMMAND_BYTES);
});

it("covers the operators, storage operations and stored types", () => {
  const text = sequences.flatMap(sequence => sequence.steps.map(step => step.command)).join("\n");
  for (const op of ["=", "+=", "-=", "*=", "/=", "%=", "<", ">", "><"]) expect(text).toContain(` f ${op} #`);
  for (const op of ["set", "merge", "append", "prepend", "insert -"]) expect(text).toMatch(new RegExp(`^data modify storage .* ${op}`, "m"));
  for (const source of ["from", "string"]) expect(text).toMatch(new RegExp(`^data modify .* ${source} storage `, "m"));
  for (const type of ["byte", "short", "int", "long", "float", "double"]) expect(text).toMatch(new RegExp(`^execute store .* ${type} \\S+ run `, "m"));
  for (const mode of ["if", "unless"]) expect(text).toMatch(new RegExp(`^execute ${mode} data storage `, "m"));
});
