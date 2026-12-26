import { expect, it } from "vitest";
import { RCON_MAX_COMMAND_BYTES } from "../packages/bridge/src/rcon.ts";
import { parseSnbt, type NbtTag } from "../packages/core/src/index.ts";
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

it("starts every storage sequence for an older Java from lists of one type and numbers it reads", () => {
  const mixed = (tag: NbtTag): boolean => tag.type === "compound" ? [...tag.value.values()].some(mixed)
    : tag.type === "list" && (new Set(tag.value.map(item => item.type)).size > 1 || tag.value.some(mixed));
  // 型の混ざったリストは、複合タグに包まれた要素（空のキー）を持つ。
  const wrapped = (tag: NbtTag): boolean => tag.type === "compound" ? tag.value.has("") || [...tag.value.values()].some(wrapped)
    : tag.type === "list" && tag.value.some(wrapped);
  const roots = (format: "json" | "snbt") => Array.from({ length: 300 }, (_, i) => generateSequence(1, i, format))
    .filter(sequence => sequence.kind === "storage").map(sequence => sequence.steps[0]!.command.replace(/^data merge storage \S+ /, ""));
  const broken = (text: string) => { const tag = parseSnbt(text); return mixed(tag) || wrapped(tag); };
  expect(roots("json").filter(broken)).toEqual([]);
  expect(roots("json").join("\n")).not.toMatch(/0x1F|0b101|1_000|1e3|1e-5/);
  expect(roots("snbt").filter(broken)).not.toEqual([]);
});
