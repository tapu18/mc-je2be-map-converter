import { expect, it } from "vitest";
import type { Range } from "../../command/arguments.ts";
import { toCommandIR, type ParsedNode } from "../../command/parser.ts";
import { evaluatesInRuntime, executeCommand, RuntimeState } from "../../runtime/command.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { runtimeCommandRejection } from "../../runtime/runtime-command.ts";

/** `random <words>`, with the range and the sequence as arguments. */
function parse(words: string, range?: Range) {
  const source = `random ${words}`;
  let start = 0;
  const nodes = source.split(" ").map((name, index): ParsedNode => {
    const at = { name, start, end: start + name.length };
    start = at.end + 1;
    if (index === 2 && range) return { kind: "argument", ...at, parser: "minecraft:int_range", value: { kind: "range", range } };
    if (name.includes(":")) return { kind: "argument", ...at, parser: "minecraft:resource_location", value: { kind: "resource", id: name, tag: false } };
    return /^\d+$/.test(name) ? { kind: "argument", ...at, parser: "brigadier:integer", value: { kind: "number", value: Number(name) } } : { kind: "literal", ...at };
  });
  return toCommandIR(source, nodes);
}

function setup(random: () => number, entities: Partial<RuntimeEntity>[] = []) {
  const messages: string[] = [];
  const host = { entities: () => entities, readBlock: () => undefined, random, broadcast: (message: string) => { messages.push(message); } } as unknown as ExecutionHost;
  const state = new RuntimeState(host);
  return { messages, run: (words: string, range?: Range, executor?: string) =>
    executeCommand(state, parse(words, range), undefined, { position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld", ...(executor && { executor }) }) };
}

const last = 1 - 2 ** -53;

it("reaches both ends of the range, and no value outside it", () => {
  for (const [min, max] of [[1, 6], [-5, 5], [1, 2147483647], [-2147483648, -2]] as const) {
    expect(setup(() => 0).run(`value ${min}..${max}`, { min, max })).toEqual({ success: true, result: min });
    expect(setup(() => last).run(`value ${min}..${max}`, { min, max })).toEqual({ success: true, result: max });
  }
  // An open end is the int limit.
  expect(setup(() => last).run("value 1..", { min: 1 })).toEqual({ success: true, result: 2147483647 });
  expect(setup(() => 0).run("value ..-2", { max: -2 })).toEqual({ success: true, result: -2147483648 });
});

it("gives each value of the range the same share of the source", () => {
  let step = 0;
  const { run } = setup(() => (step++ + 0.5) / 600);
  const counts = new Map<number, number>();
  for (let i = 0; i < 600; i++) {
    const drawn = run("value 1..6", { min: 1, max: 6 });
    if (!("success" in drawn) || !drawn.success) throw new Error("draw failed");
    counts.set(drawn.result, (counts.get(drawn.result) ?? 0) + 1);
  }
  expect([...counts]).toEqual([1, 2, 3, 4, 5, 6].map(value => [value, 100]));
});

it("fails for the ranges Java rejects, without a message", () => {
  const { run, messages } = setup(() => 0);
  for (const range of [{ min: 5, max: 5 }, { min: 0 }, { max: -1 }, {}]) {
    for (const action of ["value", "roll"]) expect(run(`${action} x`, range), JSON.stringify(range)).toMatchObject({ success: false });
  }
  expect(messages).toEqual([]);
});

it("tells every player a roll, naming the source, and keeps a value silent", () => {
  const { run, messages } = setup(() => 0, [{ id: "p", name: "Probe", type: "minecraft:player" }, { id: "s", type: "minecraft:armor_stand" }]);
  const range = { min: 1, max: 6 };
  for (const executor of ["p", "s", undefined]) expect(run("roll 1..6", range, executor)).toEqual({ success: true, result: 1 });
  run("value 1..6", range, "p");
  expect(messages).toEqual(["Probe rolled 1 (from 1 to 6)", "Armor Stand rolled 1 (from 1 to 6)", "@ rolled 1 (from 1 to 6)"]);
});

it("accepts a reset of all sequences and reports the forms that need Java's sequences", () => {
  expect(setup(() => 0).run("reset *")).toEqual({ success: true, result: 0 });
  const range = { min: 1, max: 6 };
  for (const [ir, reason] of [
    [parse("value 1..6 a:b", range), "named sequence"], [parse("roll 1..6 a:b", range), "named sequence"],
    [parse("reset a:b"), "named sequence"], [parse("reset a:b 5"), "named sequence"], [parse("reset * 5"), "sequence seed"],
  ] as const) {
    expect(evaluatesInRuntime(ir), ir.source).toBe(false);
    expect(runtimeCommandRejection(ir), ir.source).toBe(`unsupported runtime command: random: ${reason}`);
    expect(executeCommand(new RuntimeState(), ir), ir.source).toMatchObject({ success: false });
  }
});
