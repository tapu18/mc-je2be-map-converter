import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  CommandParser, compileMacroTemplate, deserializeCommandIR, executeCommand, nbtToPlain, normalizeCommandIR,
  RuntimeState, serializeCommandIR, toCommandIR, type CommandTreeNode,
} from "@je2be/core";
import { paths } from "../../bridge/src/paths.ts";
import { loadScenarios, readGolden } from "../../bridge/src/scenario/load.ts";

const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")) as CommandTreeNode, {textFormat: "snbt"});

// `function … with storage <source>` without a path passes the storage's root compound (#606).
it("storage-macro-root matches the Java golden state", () => {
  const scenario = loadScenarios().find(s => s.id === "datapack/storage-macro-root")!;
  const golden = readGolden(scenario)!;
  const state = new RuntimeState({entities: () => [], readBlock: () => undefined});
  const parse = (source: string) => {
    const parsed = parser.parse(source);
    if (!parsed.ok) throw Error(parsed.error.message);
    const normalized = normalizeCommandIR(toCommandIR(source, parsed.nodes), golden.java);
    if (!normalized.ok) throw Error(normalized.reason);
    return normalized.ir;
  };
  for (const [name, lines] of Object.entries(scenario.datapack!.functions)) {
    state.functions.set(name, lines.map(line => {
      if (!line.startsWith("$")) return parse(line);
      const result = compileMacroTemplate(parser, line, golden.java);
      if (!result.ok) throw Error(`${line}: ${result.reason}`);
      const decoded = deserializeCommandIR(serializeCommandIR({grammarVersion: golden.java, textFormat: "snbt", ir: result.ir}));
      if (!decoded.ok) throw Error(decoded.diagnostic);
      return decoded.document.ir;
    }));
  }
  for (const line of scenario.setup) expect(executeCommand(state, parse(line)), line).toMatchObject({success: true});
  for (const action of scenario.actions) {
    if (!("run" in action)) throw Error("unexpected action");
    executeCommand(state, parse(action.run));
  }
  const storage = Object.fromEntries(scenario.observe.storage!.map(key => [key, nbtToPlain(state.storage.get(key))]));
  expect({storage}).toEqual(golden.state);
});
