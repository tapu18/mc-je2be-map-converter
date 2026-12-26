// The results of functions before and after Java 1.20.3 (#1666), against the recordings of the Java servers.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CommandParser, defaultExecutionContext, executeCommand, nbtToPlain, normalizeCommandIR, RuntimeState, toCommandIR,
  type CommandTreeNode, type ExecutionHost, type RuntimeEntity,
} from "@je2be/core";
import { paths } from "./paths.ts";
import { loadScenarios, readGolden } from "./scenario/load.ts";
import type { NormalizedState, Scenario } from "./scenario/types.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, { textFormat: "snbt" });
const scenarios = loadScenarios();
const scenario = (id: string): Scenario => scenarios.find(s => s.id === id)!;

/** The scenario's runtime. The lines read the same in every version here, so only the version's boundaries differ. */
function load(s: Scenario, version: string) {
  const entities: RuntimeEntity[] = [];
  // The only command the lines leave to the host is a `tag` that matches no entity.
  const host: Partial<ExecutionHost> = { entities: () => entities, runNative: () => ({ success: false, error: "no entity was found" }) };
  const state = new RuntimeState(host as ExecutionHost);
  const context = defaultExecutionContext();
  const parse = (line: string) => {
    const macro = line.startsWith("$");
    const source = macro ? line.slice(1).replace("$(n)", "3") : line;
    const parsed = parser.parse(source);
    if (!parsed.ok) throw new Error(`${line}: ${parsed.error.message}`);
    const ir = toCommandIR(source, parsed.nodes);
    if (macro) {
      const amount = ir.command!.nodes.at(-1)!;
      ir.macro = { version, textFormat: "json", arguments: [{ start: amount.start, end: amount.end, parser: "brigadier:integer", parts: [{ key: "n" }] }] };
      return ir;
    }
    const normalized = normalizeCommandIR(ir, version);
    if (!normalized.ok) throw new Error(`${line}: ${normalized.reason}`);
    return normalized.ir;
  };
  const run = (line: string) => executeCommand(state, parse(line), undefined, context);
  for (const line of s.setup) {
    if (line.startsWith("summon ")) entities.push({ id: `entity-${entities.length + 1}`, type: "minecraft:marker", tags: ["t_fork"], position: [8, -50, 8], rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 0 });
    else expect(run(line), line).toMatchObject({ success: true });
  }
  for (const [id, lines] of Object.entries(s.datapack!.functions)) state.functions.set(id, lines.filter(line => !line.startsWith("#")).map(parse));
  for (const [id, tag] of Object.entries(s.datapack!.functionTags!)) state.functionTags.set(id, tag.values.map(value => typeof value === "string" ? value : value.id));
  return { state, run };
}

describe.each([["1.20.2", "1.20.2"], ["1.20.3", "1.20.3"], ["26.3", undefined]])("function results of Java %s", (version, recorded) => {
  const golden = (s: Scenario): NormalizedState => readGolden(s, undefined, recorded)!.state;

  it("matches the recorded stores", () => {
    const s = scenario("datapack/function-result");
    const { state, run } = load(s, version);
    for (const action of s.actions) if ("run" in action) run(action.run);
    expect({ scores: { r: Object.fromEntries(state.scores.objectives.get("r")!) }, storage: { "t:result": nbtToPlain(state.storage.get("t:result")) } }).toEqual(golden(s));
  });

  it("matches whether the recorded command blocks succeeded", () => {
    const s = scenario("convert/function-result-chain");
    const { state, run } = load(s, version);
    const placed = s.actions.flatMap(action => "commandBlocks" in action ? action.commandBlocks : []);
    for (const [index, block] of placed.entries()) if (block.kind === "impulse" && run(block.command).success === true) run(placed[index + 1]!.command);
    expect(Object.fromEntries(state.scores.objectives.get("cb")!)).toEqual(golden(s).scores!.cb);
  });
});
