import { expect, it } from "vitest";
import type { CommandIR } from "../command/parser.ts";
import { serializeCommandIR } from "../command/ir-codec.ts";
import { RuntimeState, executeCommand } from "./command.ts";
import type { ExecutionHost } from "./context.ts";
import { loadDatapacks } from "./datapacks.ts";

const call = (id: string): CommandIR => ({source: `function ${id}`, context: [], command: {name: "function", nodes: [
  {kind: "argument", name: "name", parser: "minecraft:function", start: 9, end: 9 + id.length, value: {kind: "resource", id, tag: false}},
]}});
const plain = (source: string): CommandIR => ({source, context: [], command: {name: source.split(" ")[0]!, nodes: []}});

it("tells the host where lines that only write blocks follow each other (#1692)", () => {
  const seen: string[] = [];
  let broken = false;
  const state = new RuntimeState({
    blockWriteRun: open => { seen.push(open ? "(" : ")"); },
    runNative: (_command, _context, source) => {
      if (broken && source === "clone b") throw Error("broken");
      seen.push(source);
      return {success: true, result: 1};
    },
  } as Partial<ExecutionHost> as ExecutionHost);
  const line = (ir: CommandIR) => serializeCommandIR({grammarVersion: "test", textFormat: "snbt", ir});
  loadDatapacks(state, {schemaVersion: 1, packs: [{tags: {}, functions: {
    "x:a": [plain("fill a"), plain("clone b"), plain("say c"), plain("fill d"), call("x:b"), plain("fill g")].map(line),
    "x:b": [plain("fill e"), plain("fill f")].map(line),
  }}]});
  executeCommand(state, call("x:a"));
  expect(seen.splice(0).join(" ")).toBe("( fill a clone b ) say c ( fill d ) ( fill e fill f fill g )");
  broken = true;
  expect(() => executeCommand(state, call("x:a"))).toThrow("broken");
  expect(seen.splice(0).join(" ")).toBe("( fill a )");
  executeCommand(state, call("x:a"), {instructions: 2, depth: 128, branches: 1});
  expect(seen.join(" ")).toBe("( fill a )");
});
