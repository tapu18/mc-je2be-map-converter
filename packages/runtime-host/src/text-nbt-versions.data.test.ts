import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { paths } from "@je2be/bridge";
import { CommandParser, executeCommand, normalizeCommandIR, RuntimeState, toCommandIR, type CommandTreeNode } from "@je2be/core";
import { rewriteRuntimeNative, type ExecutionHost } from "@je2be/core/host";
import { bedrockRuns, delegatedText, javaRuns, versionCases, versionSetup } from "../../bridge/src/scenario/runtime-host/text-nbt.ts";

const tree = JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode;
const golden = JSON.parse(readFileSync(new URL("./text-nbt-versions.java.json", import.meta.url), "utf8")) as Record<string, Record<string, unknown>>;

it.each(Object.keys(golden))("shows nbt components with the text of Java %s (#840)", version => {
  const shown: string[] = [];
  const state = new RuntimeState({
    entities: () => [], readBlock: () => undefined,
    runNative: (command, _context, source) => {
      const native = rewriteRuntimeNative(command, source);
      if (native.status !== "rewritten") return {success: false, error: JSON.stringify(native)};
      shown.push(native.command);
      return {success: true, result: 1};
    },
  } as ExecutionHost);
  const run = (source: string) => {
    const parser = new CommandParser(tree, {textFormat: ["1.20.6", "1.21.4"].includes(version) ? "json" : "snbt", version});
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error(`${source}: ${parsed.error.message}`);
    const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), version);
    if (!normalized.ok) throw new Error(normalized.reason);
    return executeCommand(state, normalized.ir);
  };
  for (const [key, value] of Object.entries(versionSetup)) expect(run(`data modify storage probe:text ${key} set value ${value}`), key).toMatchObject({success: true});
  const observed: Record<string, unknown> = {}, expected: Record<string, unknown> = {};
  for (const [key, text] of Object.entries(versionCases)) {
    shown.length = 0;
    const result = run(`tellraw @a ${JSON.stringify(text)}`);
    observed[key] = shown.length === 1 ? bedrockRuns(delegatedText(shown[0]!).rawtext, {}) : result;
    expected[key] = javaRuns(golden[version]![key]);
  }
  // BE has no keybind component, so such a value fails when the line runs.
  for (const key of ["tag_14", ...typeof golden[version]!.text_41 === "object" ? ["text_41"] : []]) {
    expect(observed[key], key).toMatchObject({success: false, error: expect.stringContaining("keybind")});
    expected[key] = observed[key];
  }
  // BE has 16 colors; a hex color becomes the nearest one.
  expect(expected.tag_7).toEqual([["a", "#012345"]]);
  expected.tag_7 = [["a", "black"]];
  expect(observed).toEqual(expected);
});
