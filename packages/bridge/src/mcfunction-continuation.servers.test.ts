import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { collectDatapacks, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { startScenarioJava, type ScenarioJavaVersion } from "./scenario/datapack.ts";
import type { JavaServer } from "./java.ts";

/**
 * Raw .mcfunction bytes for the line continuation rules (#623). Each case is written verbatim so that
 * trailing whitespace, tabs, CRLF and the final newline are under the test's control.
 */
const FILES: Record<string, string> = {
  // Spaces before the backslash survive; the next line's leading spaces and tabs do not.
  ws: 'data modify storage lc:out ws set value "a  \\\n\t  b"\n',
  // Whitespace after the backslash: continues only if the line is trimmed before the check.
  after: 'data modify storage lc:out after set value "a\\ \t\n b"\n',
  // A comment-looking line inside a continuation is appended as text.
  comment_mid: 'data modify storage lc:out comment_mid set value "a\\\n# c\\\nb"\n',
  // A comment that ends with a backslash swallows the next line.
  comment_head: "# head \\\nscoreboard players set comment_head lc 1\nscoreboard players set comment_head_after lc 1\n",
  // An empty line ends the continuation (it contributes nothing and does not end with a backslash).
  empty_mid: "scoreboard players set empty_a lc 1\\\n\nscoreboard players set empty_b lc 2\n",
  // The space kept before the backslash stays at the end when an empty line follows.
  trailing_space: "scoreboard players set trailing_space lc 1 \\\n\n",
  // A greedy message argument takes the trailing space.
  trailing_message: "say trailing \\\n\n",
  multi: "scoreboard players \\\n  set \\\n  multi lc 3\n",
  crlf: "scoreboard players \\\r\n  set crlf lc 4\r\n",
  cr: "scoreboard players \\\r  set cr lc 5\r",
  macro: '$data modify storage lc:out macro set value "$(v) \\\n  x"\n',
  // A macro variable split across physical lines.
  macro_split: '$data modify storage lc:out macro_split set value "$(\\\nv)"\n',
  // A continued line starting with $ does not turn a plain command into a macro line.
  dollar_cont: 'data modify storage lc:out dollar_cont set value "a\\\n$(v)"\n',
  // Backslash on the last line.
  eof_newline: "scoreboard players set eof_newline lc 1\\\n",
  eof_bare: "scoreboard players set eof_bare lc 1\\",
  eof_blank: "scoreboard players set eof_blank lc 1\\\n\n",
  // A line after a continuation that fails to parse drops the whole function, like any other parse error.
  invalid_after: "scoreboard players set invalid_after lc 1\nscoreboard players \\\n  sett x lc 1\n",
};
const CALLS: Record<string, string> = { macro: ' {v:"V"}', macro_split: ' {v:"V"}' };
const SCORES = ["comment_head", "comment_head_after", "empty_a", "empty_b", "trailing_space", "multi", "crlf", "cr", "eof_newline", "eof_bare", "eof_blank", "invalid_after"];
const STORAGE = ["ws", "after", "comment_mid", "macro", "macro_split", "dollar_cont"];

async function measure(java: JavaServer, functionDirectory: string) {
  const root = join(java.worldDirectory, "datapacks", "je2be-scenario", "data", "lc", functionDirectory);
  for (const [name, body] of Object.entries({ ...FILES, ready: "return 1\n" })) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, `${name}.mcfunction`), body);
  }
  await java.exec("scoreboard objectives add lc dummy");
  const from = java.log.length;
  await java.exec("reload");
  const deadline = Date.now() + 30_000;
  while (!(await java.exec("function lc:ready")).startsWith("Running function")) {
    if (Date.now() >= deadline) throw new Error(`reload did not finish:\n${java.log.slice(from).join("\n")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const loaded: Record<string, boolean> = {};
  for (const name of Object.keys(FILES)) {
    const output = await java.exec(`function lc:${name}${CALLS[name] ?? ""}`);
    loaded[name] = !/Unknown function/.test(output);
  }
  const scores: Record<string, number | null> = {};
  for (const name of SCORES) {
    const output = await java.exec(`scoreboard players get ${name} lc`);
    const match = / has (-?\d+) \[/.exec(output);
    scores[name] = match ? Number(match[1]) : null;
  }
  const storage: Record<string, string | null> = {};
  for (const key of STORAGE) {
    const output = await java.exec(`data get storage lc:out ${key}`);
    const match = /has the following contents: "(.*)"$/.exec(output.trim());
    storage[key] = match ? match[1]! : null;
  }
  // Keep the failing function and the cause; the rest is the stack trace.
  const log = java.log.slice(from);
  const errors = log.flatMap((line, i) => /Failed to load function/.test(line)
    ? [`${line.replace(/^.*?(Failed to load function)/, "$1")}: ${(log[i + 1] ?? "").replace(/^.*IllegalArgumentException: /, "")}`] : []).sort();
  return { loaded, scores, storage, errors };
}

const golden = new URL("./mcfunction-continuation.java.json", import.meta.url);

describe("mcfunction line continuation (#623)", () => {
  const versions = [fixedJavaVersion, "1.20.4"];
  for (const version of versions) {
    it(`matches the converter's continuation joining on Java ${version}`, async () => {
      const source = javaGrammarSources().find((s) => s.version === version)!;
      const grammar = await setupJavaGrammar(source);
      const scenarioVersion: ScenarioJavaVersion | undefined = version === fixedJavaVersion ? undefined : {
        runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory }, packFormat: grammar.packFormat,
        packMinor: grammar.packMinor, functionDirectory: source.functionDirectory,
      };
      const java = await startScenarioJava({ functions: {} }, scenarioVersion);
      let observed: Awaited<ReturnType<typeof measure>>;
      let converted: ReturnType<typeof collectDatapacks>;
      try {
        observed = await measure(java, source.functionDirectory);
        await java.exec("save-all flush");
        converted = collectDatapacks(java.worldDirectory);
      } finally { await java.stop(); }

      const all = JSON.parse((() => { try { return readFileSync(golden, "utf8"); } catch { return "{}"; } })()) as Record<string, unknown>;
      if (process.env.JE2BE_RECORD === "1") {
        all[version] = observed;
        writeFileSync(golden, JSON.stringify(all, null, 2) + "\n");
      }
      expect(observed).toEqual(all[version]);

      // The converter ships exactly the functions Java loaded.
      const pack = converted.packs.find((p) => p.name === "je2be-scenario")!;
      const shipped = Object.fromEntries(Object.keys(FILES).map((name) => [name, `lc:${name}` in pack.functions]));
      expect(shipped).toEqual(observed.loaded);
      // Java names the logical line by its first physical line ("on line 2"); the report uses the same number.
      expect(converted.report.diagnostics.filter((d) => d.pack === "je2be-scenario")
        .map((d) => [d.path.replace(/^.*\//, ""), d.reason])).toEqual([
        ["eof_bare.mcfunction:1", "line continuation at end of file"],
        ["eof_newline.mcfunction:1", "line continuation at end of file"],
        ["invalid_after.mcfunction:2", "command parse failed"],
        ["trailing_space.mcfunction:1", "command parse failed"],
      ]);
    });
  }
});
