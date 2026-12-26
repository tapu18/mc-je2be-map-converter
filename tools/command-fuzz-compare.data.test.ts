import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { paths } from "../packages/bridge/src/paths.ts";
import { CommandParser } from "../packages/core/src/index.ts";
import { FuzzComparer, type JavaStep } from "./command-fuzz-compare.ts";
import type { FuzzSequence } from "./command-fuzz-generate.ts";
import { classify, KNOWN_DIFFERENCES, planLabel } from "./command-fuzz-known.ts";

const tree = JSON.parse(readFileSync(paths.commandsReport, "utf8"));
const comparer = new FuzzComparer(new CommandParser(tree, { textFormat: "snbt" }), "26.3");
const legacy = new FuzzComparer(new CommandParser(tree, { textFormat: "json" }), "1.20.4");
const sequence = (commands: string[]): FuzzSequence => ({
  index: 0, kind: "storage", storage: "fz:s0", holders: [],
  steps: commands.map((command, i) => ({ command, wrapped: `execute store result score #r0.${i} r store success score #s0.${i} r run ${command}` })),
});
const java = (result: number, success: number, storage: string): JavaStep => ({
  response: "", result: `#r0 has ${result} [r]`, success: `#s0 has ${success} [r]`, storage: `Storage fz:s0 has the following contents: ${storage}`,
});
const commands = ["data merge storage fz:s0 {a:1,l:[1,\"x\"]}", "data modify storage fz:s0 a set value 2", "data modify storage fz:s0 a set value 2"];

it("finds nothing when Java and the runtime agree", () => {
  expect(comparer.compare(sequence(commands), [java(1, 1, "{l: [1, \"x\"], a: 1}"), java(1, 1, "{a: 2, l: [1, \"x\"]}"), java(0, 0, "{a: 2, l: [1, \"x\"]}")])).toEqual([]);
});

it("reports a difference once and continues from Java's state", () => {
  const found = comparer.compare(sequence(commands), [java(1, 1, "{a: 1, l: [1, \"x\"]}"), java(1, 1, "{a: 3, l: []}"), java(1, 1, "{a: 2, l: []}")]);
  expect(found).toMatchObject([{ kind: "silent", step: 1, fields: { storage: ["{\"a\":3:int,\"l\":[]}", "{\"a\":2:int,\"l\":[1:int,\"x\"]}"] } }]);
});

it("separates commands that only one side can read", () => {
  const invalid = { ...java(0, 0, "{}"), response: "Expected literal<--[HERE]" };
  expect(comparer.compare(sequence(["data get storage fz:s0"]), [invalid])).toMatchObject([{ kind: "accepts-invalid" }]);
  expect(comparer.compare(sequence(["data get storage fz:s0 a["]), [invalid])).toEqual([]);
  expect(comparer.compare(sequence(["data get storage fz:s0 a["]), [java(0, 0, "{}")])).toMatchObject([{ kind: "rejects-valid" }]);
});

it("does not take an unreadable Java response for a difference", () => {
  expect(() => comparer.compare(sequence(["data get storage fz:s0"]), [{ ...java(1, 1, "{}"), storage: "?" }])).toThrow("応答を読めない");
});

it("runs the commands of an older Java with its own rules", () => {
  const append = sequence(["data merge storage fz:s0 {l:[1]}", "data modify storage fz:s0 l append value \"x\""]);
  const rejected = [java(1, 1, "{l: [1]}"), java(0, 0, "{l: [1]}")];
  expect(legacy.compare(append, rejected)).toEqual([]);
  expect(comparer.compare(append, rejected)).toMatchObject([{ kind: "silent", step: 1 }]);
});

it("does not take half of an emoji, which RCON shows as ?, for a difference", () => {
  const half = sequence(["data merge storage fz:s0 {s:\"😀z\"}", "data modify storage fz:s0 c set string storage fz:s0 s -3 -2"]);
  expect(comparer.compare(half, [java(1, 1, "{s: \"😀z\"}"), java(1, 1, "{s: \"😀z\", c: \"?\"}")])).toEqual([]);
});

it("exits with 0 only when every difference is a known one", () => {
  const known = comparer.compare(sequence(["data merge storage fz:s0 {a:0.5f}", "data modify storage fz:s0 b set string storage fz:s0 a"]),
    [java(1, 1, "{a: 0.5f}"), java(1, 1, "{a: 0.5f, b: \"0.5f\"}")]);
  const fresh = comparer.compare(sequence(commands.slice(0, 2)), [java(1, 1, "{a: 1, l: [1, \"x\"]}"), java(1, 1, "{a: 3, l: []}")]);
  expect(classify([], "snbt")).toEqual({ known: new Map(), fresh: [], exitCode: 0 });
  expect(classify(known, "snbt")).toEqual({ known: new Map([[553, 1]]), fresh: [], exitCode: 0 });
  expect(classify([...known, ...fresh], "snbt")).toEqual({ known: new Map([[553, 1]]), fresh, exitCode: 1 });
});

it("gives every excluded issue one plan", () => {
  for (const { issue, plan } of KNOWN_DIFFERENCES) expect(KNOWN_DIFFERENCES.filter(known => known.issue === issue).every(known => known.plan === plan)).toBe(true);
  expect([553, 1645, 1649].map(planLabel)).toEqual(["直す予定", "直す予定", "直す予定"]);
  expect([1646, 1647, 1648].map(planLabel)).toEqual(["再現しない差", "再現しない差", "再現しない差"]);
});

it("knows a filter that stops matching once the target list is made, but not a plain path", () => {
  const append = (path: string) => comparer.compare(sequence(["data merge storage fz:s0 {b:{c:[]}}", `data modify storage fz:s0 ${path} append value 1`]),
    [java(1, 1, "{b: {c: []}}"), java(1, 1, "{b: {c: [{s: [2]}]}}")]);
  expect(classify(append("b{c:[]}.c[].s"), "snbt")).toEqual({ known: new Map([[1649, 1]]), fresh: [], exitCode: 0 });
  expect(classify(append("b.c[].s"), "snbt")).toMatchObject({ exitCode: 1 });
});

it("knows a value below the int range written to an array, but no other element", () => {
  const store = (before: string, after: string) => {
    const [first, second] = sequence([`data merge storage fz:s0 {b:${before}}`, "scoreboard players set #n f -1"]).steps;
    second!.wrapped = "execute store result storage fz:s0 b[0] double 10000000000 run scoreboard players set #n f -1";
    const unset = { ...java(0, 0, `{b: ${after}}`), result: "Can't get value of", success: "Can't get value of" };
    return classify(legacy.compare({ ...sequence([]), steps: [first!, second!] }, [java(1, 1, `{b: ${before}}`), unset]), "json");
  };
  expect(store("[B;5b,6b]", "[B;-1b,6b]")).toEqual({ known: new Map([[1645, 1]]), fresh: [], exitCode: 0 });
  expect(store("[I;5,6]", "[I;2147483647,6]")).toEqual({ known: new Map([[1645, 1]]), fresh: [], exitCode: 0 });
  expect(store("[B;5b,6b]", "[B;-1b,7b]")).toMatchObject({ exitCode: 1 });
  expect(store("[B;5b,6b]", "[B;-1b]")).toMatchObject({ exitCode: 1 });
});

it("knows the differences of an older Java only there", () => {
  const minimum = legacy.compare(sequence(["data merge storage fz:s0 {a:-3000000000L}", "data get storage fz:s0 a"]),
    [java(1, 1, "{a: -3000000000L}"), java(2147483647, 1, "{a: -3000000000L}")]);
  const mixed = legacy.compare(sequence(["data merge storage fz:s0 {}", "data modify storage fz:s0 a set value [1,\"x\"]"]),
    [java(0, 0, "{}"), { ...java(0, 0, "{}"), response: "Can't insert TAG_String into list of TAG_Int...[1,\"x\"]<--[HERE]" }]);
  const error = legacy.compare(sequence(["data merge storage fz:s0 {l:[1]}", "data modify storage fz:s0 l[{a:1}].b set value 2"]),
    [java(1, 1, "{l: [1]}"), { ...java(0, 0, "{l: [1]}"), response: "An unexpected error occurred trying to execute that command", result: "Can't get value of", success: "Can't get value of" }]);
  const retyped = legacy.compare(sequence(["data merge storage fz:s0 {l:[]}", "data modify storage fz:s0 l insert 1 value [2]", "data modify storage fz:s0 l append value {a:1}"]),
    [java(1, 1, "{l: []}"), { ...java(0, 0, "{l: []}"), response: "Invalid list index: 1" }, java(0, 0, "{l: []}")]);
  const all = [...minimum, ...mixed, ...error, ...retyped];
  expect(classify(all, "json")).toEqual({ known: new Map([[1645, 1], [1646, 1], [1647, 1], [1648, 1]]), fresh: [], exitCode: 0 });
  expect(classify(all, "snbt")).toMatchObject({ fresh: all, exitCode: 1 });
});
