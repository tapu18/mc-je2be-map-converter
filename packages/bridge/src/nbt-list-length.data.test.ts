// Lists of a condition that are longer than the list of the value (#1480). The expected results are Java's own records of
// scenarios/datapack/nbt-list-length.json on both sides of the change (1.20.4 and 1.20.5) and on the fixed version.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deserializeCommandIR, nbt, normalizeCommandIR, parseSnbt, readNbtPath, serializeCommandIR, StringReader, type ArgumentValue, type CommandIR, type NbtCompound } from "@je2be/core";
import { getNbtPath, matchesNbt, setNbtPath } from "@je2be/core/host";
import { repoRoot } from "./paths.ts";

const read = (suffix: string) => JSON.parse(readFileSync(join(repoRoot, `scenarios/datapack/nbt-list-length${suffix}.json`), "utf8"));
const lines: string[] = read("").datapack.functions["t:storage"];
const cases = lines.flatMap((line, i) => {
  const value = /^data modify storage t:c v set value (.*)$/.exec(line)?.[1];
  const [, name, pattern] = /success score (#\w+) t if data storage t:c (\{.*\})$/.exec(lines[i + 1] ?? "") ?? [];
  return value !== undefined && name && pattern ? [{ name, value: nbt.compound({ v: parseSnbt(value) }), pattern }] : [];
});

/** The argument as normalization leaves it for a world of `version`, after a round trip through the pack. */
function normalized(value: ArgumentValue, version: string, parser = "minecraft:nbt_path"): ArgumentValue {
  const ir: CommandIR = { source: "", context: [{ kind: "if", nodes: [{ kind: "argument", name: "x", parser, start: 0, end: 0, value }] }] };
  const result = normalizeCommandIR(ir, version);
  if (!result.ok) throw Error(result.reason);
  const decoded = deserializeCommandIR(serializeCommandIR({ grammarVersion: version, textFormat: "snbt", ir: result.ir }));
  if (!decoded.ok) throw Error(decoded.diagnostic);
  const node = decoded.document.ir.context[0]!.nodes[0]!;
  if (!node.value) throw Error("expected an argument");
  return node.value;
}
const path = (text: string, version: string) => {
  const value = normalized({ kind: "nbtPath", path: readNbtPath(new StringReader(text)) }, version);
  if (value.kind !== "nbtPath") throw Error("expected a path");
  return value.path;
};

describe.each([["1.20.4", ".java.1.20.4", true], ["1.20.5", ".java.1.20.5", false], ["26.3", ".java", false]])("list lengths of Java %s", (version, file, loose) => {
  const golden = read(file);
  const scores: Record<string, number> = golden.state.scores.t;

  it("matches the recorded conditions", () => {
    expect(golden.java).toBe(version);
    expect(cases).toHaveLength(20);
    const expected = Object.fromEntries(cases.map(({ name }) => [name, scores[name] === 1]));
    expect(Object.fromEntries(cases.map(({ name, value, pattern }) => [name, matchesNbt(value, parseSnbt(pattern), loose)]))).toEqual(expected);
    expect(Object.fromEntries(cases.map(({ name, value, pattern }) => [name, getNbtPath(value, path(pattern, version)).length > 0]))).toEqual(expected);
  });

  it("carries the version to selectors and blocks", () => {
    const value = parseSnbt("{l:[{a:1},{b:1}]}"), mark = loose ? { looseLists: true } : {};
    expect(normalized({ kind: "selector", selector: { variable: "e", arguments: [{ key: "nbt", negated: true, value: { kind: "nbt", value } }] } }, version, "minecraft:entity"))
      .toEqual({ kind: "selector", selector: { variable: "e", arguments: [{ key: "nbt", negated: true, value: { kind: "nbt", value, ...mark } }] } });
    const block = { kind: "block" as const, id: "minecraft:chest", tag: false, states: {}, nbt: value };
    expect(normalized(block, version, "minecraft:block_predicate")).toEqual({ ...block, ...mark });
    expect(normalized(block, version, "minecraft:block_state")).toEqual(block);
  });
});

it("marks an item tag of Java 1.20.4 and leaves conditions without long lists alone", () => {
  const legacy = (tag: string) => normalized({ kind: "itemPredicate", id: "minecraft:stick", tag: false, alternatives: [], legacyTag: parseSnbt(tag) as NbtCompound }, "1.20.4", "minecraft:item_predicate");
  expect(legacy("{l:[1,1]}")).toMatchObject({ alternatives: [[{ op: "~", looseLists: true }]] });
  expect(JSON.stringify(path("{l:[1]}.l[{a:1}]", "1.20.4"))).not.toContain("looseLists");
});

it("does not store the mark with an element that a filter creates", () => {
  const root = parseSnbt("{}");
  setNbtPath(root, path("made[{l:[{a:1},{b:1}]}].x", "1.20.4"), nbt.int(1));
  expect(root).toEqual(parseSnbt("{made:[{l:[{a:1},{b:1}],x:1}]}"));
});
