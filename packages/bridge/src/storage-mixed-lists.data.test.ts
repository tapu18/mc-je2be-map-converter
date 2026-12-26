// Lists that hold values of different types (#1533). The expected results are Java's own records of
// scenarios/datapack/storage-mixed-*.json on both sides of the change (1.21.4 and 1.21.5) and on the fixed version.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CommandParser, compileMacroTemplate, deserializeCommandIR, executeCommand, nbtToPlain, RuntimeState, serializeCommandIR, toCommandIR, type CommandIR, type CommandTreeNode } from "@je2be/core";
import { paths, repoRoot } from "./paths.ts";

const read = (file: string) => JSON.parse(readFileSync(join(repoRoot, `scenarios/datapack/${file}.json`), "utf8"));
const tree = JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode;

/** Run the scenario as a pack converted from a world of `version` does. */
function run(scenario: string, version: string) {
  const textFormat = version === "1.21.4" ? "json" as const : "snbt" as const;
  const parser = new CommandParser(tree, { textFormat }), state = new RuntimeState();
  const parse = (line: string): CommandIR => {
    let ir: CommandIR;
    if (line.startsWith("$")) {
      const macro = compileMacroTemplate(parser, line, version);
      if (!macro.ok) throw Error(line);
      ir = macro.ir;
    } else {
      const parsed = parser.parse(line);
      if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`);
      ir = toCommandIR(line, parsed.nodes);
    }
    const decoded = deserializeCommandIR(serializeCommandIR({ grammarVersion: version, textFormat, ir }));
    if (!decoded.ok) throw Error(decoded.diagnostic);
    return decoded.document.ir;
  };
  const { setup, datapack, actions } = read(scenario);
  for (const [id, lines] of Object.entries(datapack.functions) as [string, string[]][]) state.functions.set(id, lines.map(parse));
  for (const line of [...setup, ...actions.map((action: { run: string }) => action.run)]) executeCommand(state, parse(line));
  const scores = Object.fromEntries(state.scores.trackedHolders().flatMap(holder => {
    const value = state.scores.get(holder, "t");
    return value === undefined ? [] : [[holder, value]];
  }));
  return { state, scores, storage: nbtToPlain(state.storage.get("t:c")) };
}

describe.each([
  ["storage-mixed-lists", "1.21.4", ".java.1.21.4"], ["storage-mixed-lists", "1.21.5", ".java.1.21.5"], ["storage-mixed-lists", "26.3", ".java"],
  ["storage-mixed-literals", "1.21.5", ".java.1.21.5"], ["storage-mixed-literals", "26.3", ".java"],
])("%s of Java %s", (scenario, version, suffix) => {
  it("matches the recorded results, success flags and storage", () => {
    const golden = read(scenario + suffix);
    expect(golden.java).toBe(version);
    const { scores, storage } = run(scenario, version);
    const expected = { ...golden.state.scores.t };
    // Java 1.21.4 throws while creating the element and abandons the function, so nothing is stored. The core only fails the command.
    if (scenario === "storage-mixed-lists" && version === "1.21.4") {
      expect(expected).not.toHaveProperty("#filter_new");
      Object.assign(expected, { "#filter_new": 0, "#filter_new_ok": 0 });
    }
    expect(scores).toEqual(expected);
    expect(storage).toEqual(golden.state.storage["t:c"]);
  });
});

it("saves a list as Java does: wrapped while mixed, plain when the types agree again", () => {
  const { state } = run("storage-mixed-lists", "26.3"), value = state.storage.get("t:c").value;
  expect(value.get("append_text")).toEqual({ type: "list", elementType: "compound", value: [
    { type: "compound", value: new Map([["", { type: "int", value: 1 }]]) }, { type: "compound", value: new Map([["", { type: "string", value: "x" }]]) },
  ] });
  expect(value.get("remove_text")).toEqual({ type: "list", elementType: "int", value: [{ type: "int", value: 1 }, { type: "int", value: 2 }] });
  expect(value.get("all_text")).toEqual({ type: "list", elementType: "string", value: [{ type: "string", value: "x" }, { type: "string", value: "x" }] });
});
