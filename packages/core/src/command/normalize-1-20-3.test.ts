import { expect, it } from "vitest";
import { deserializeCommandIR, serializeCommandIR } from "./ir-codec.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import type { CommandIR } from "./parser.ts";

const line = (name: string): CommandIR => ({ source: `${name} t:f`, context: [], command: { name, nodes: [
  { kind: "argument", name: "name", parser: "minecraft:function", start: 9, end: 12, value: { kind: "resource", id: "t:f", tag: false } },
] } });
const normalized = (ir: CommandIR, version: string) => {
  const result = normalizeCommandIR(ir, version);
  if (!result.ok) throw new Error(result.reason);
  return result.ir;
};

it("marks only function calls written before 1.20.3, and keeps the mark in the pack (#1666)", () => {
  const ir = normalized(line("function"), "1.20.2");
  expect(ir.command?.legacyResult).toBe(true);
  const document = { grammarVersion: "1.20.2", textFormat: "json" as const, ir };
  expect(deserializeCommandIR(serializeCommandIR(document))).toEqual({ ok: true, document });
  expect(normalized(line("function"), "1.20.3").command).not.toHaveProperty("legacyResult");
  expect(normalized(line("say"), "1.20.2").command).not.toHaveProperty("legacyResult");
});
