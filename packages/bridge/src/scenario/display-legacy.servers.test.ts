import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { CommandParser, nbtToPlain, type CommandTreeNode } from "@je2be/core";
import { displayLegacyScenario, displayLegacyState, parseTexts } from "./display-host.ts";
import { runJava } from "./run.ts";

it("reads and writes display item tags and JSON text like Java 1.20.4 (#890)", async () => {
  const g = await setupJavaGrammar(javaGrammarSources().find(source => source.version === "1.20.4")!);
  const java = await runJava(displayLegacyScenario, {
    runtime: {java: g.java, serverDirectory: g.serverDirectory}, packFormat: g.packFormat,
    packMinor: g.packMinor, functionDirectory: g.source.functionDirectory,
  });
  const parser = new CommandParser(JSON.parse(readFileSync(g.commandsPath, "utf8")) as CommandTreeNode, {textFormat: "json", version: "1.20.4"});
  const runtime = displayLegacyState(parser);
  expect(Object.fromEntries(runtime.scores.objectives.get("r")!)).toEqual(java.state.scores!.r);
  expect(parseTexts(nbtToPlain(runtime.storage.get("p:d")) as Record<string, unknown>)).toEqual(parseTexts(java.state.storage!["p:d"] as Record<string, unknown>));
});
