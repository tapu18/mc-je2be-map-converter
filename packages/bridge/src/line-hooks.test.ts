import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { afterEach, expect, it } from "vitest";
import { addLineHooks } from "./line-hooks.ts";

const hooks = globalThis as { je2beLines?: unknown };
afterEach(() => { delete hooks.je2beLines; });

const bundle = () => buildSync({ entryPoints: [fileURLToPath(new URL("../../core/src/host.ts", import.meta.url))], bundle: true, format: "esm", platform: "neutral", target: "es2022", write: false }).outputFiles[0]!.text;

it("reports the borders of every function line and selection of the bundled runtime", async () => {
  const { RuntimeState, executeCommand, functionCall } = await import(`data:text/javascript;base64,${Buffer.from(addLineHooks(bundle())).toString("base64")}`);
  const word = (name: string, value: string) => ({ kind: "argument", name, start: 0, end: 0, value: { kind: "word", value } });
  const set = (holder: string) => ({ source: `set ${holder}`, context: [], command: { name: "scoreboard", nodes: [
    { kind: "literal", name: "players" }, { kind: "literal", name: "set" }, word("targets", holder), word("objective", "o"),
    { kind: "argument", name: "score", start: 0, end: 0, value: { kind: "number", value: 1 } }] } });
  const state = new RuntimeState();
  state.scores.addObjective("o");
  state.functions.set("a:inner", [set("x")]);
  state.functions.set("a:outer", [functionCall("a:inner"), set("y")]);
  executeCommand(state, functionCall("a:outer"));
  expect(state.scores.get("y", "o")).toBe(1);

  const seen: string[] = [];
  hooks.je2beLines = {
    enter: (name: string, number: number, line: { source: string }) => { seen.push(`> ${name}:${number} ${line.source}`); },
    leave: (result: { success: boolean }) => { seen.push(`< ${result.success}`); },
    select: (run: () => unknown) => run(),
  };
  executeCommand(state, functionCall("a:outer"));
  expect(seen).toEqual(["> a:outer:1 function a:inner", "> a:inner:1 set x", "< true", "< false", "> a:outer:2 set y", "< true"]);
});

it("fails when the runtime no longer has the border", () => {
  expect(() => addLineHooks(bundle().replaceAll("depth + 1", "depth + 2"))).toThrow("expected one place");
});
