import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { startScenarioJava, type ScenarioJavaVersion } from "./scenario/datapack.ts";
import type { JavaServer } from "./java.ts";

/**
 * Function tags that reference a function Java failed to load, or one that never existed (#630).
 * `t:bad` has a parse error; every other function is valid and only counts its own runs.
 */
const count = (name: string) => [`scoreboard players add ${name} t 1`];
export const FUNCTIONS: Record<string, string[]> = {
  bad: ["scoreboard players add bad t 1", "scoreboard players sett bad t 1"],
  load_good: count("load_good"),
  tick_good: count("tick_good"),
  a: count("a"),
  b: count("b"),
  // A function that names a broken tag or a broken function.
  tag_caller: ["scoreboard players add tag_caller_before t 1", "function #t:mixed", "scoreboard players add tag_caller_after t 1"],
  direct_caller: ["scoreboard players add direct_caller_before t 1", "function t:bad", "scoreboard players add direct_caller_after t 1"],
};
export const TAGS: Record<string, { values: unknown[] }> = {
  "minecraft:load": { values: ["t:load_good", "t:bad"] },
  "minecraft:tick": { values: ["t:tick_good", "t:bad"] },
  "t:mixed": { values: ["t:a", "t:bad"] },
  "t:clean": { values: ["t:b"] },
  "t:nested": { values: ["#t:mixed", "t:b"] },
  "t:optional": { values: ["t:a", { id: "t:bad", required: false }] },
  "t:undefined": { values: ["t:a", "t:nonexistent"] },
};
const CUSTOM = ["t:mixed", "t:clean", "t:nested", "t:optional", "t:undefined"];
const SCORES = ["bad", "load_good", "a", "b", "tag_caller_before", "tag_caller_after", "direct_caller_before", "direct_caller_after"];

async function scores(java: JavaServer, names: string[]): Promise<Record<string, number | null>> {
  const result: Record<string, number | null> = {};
  for (const name of names) {
    const match = / has (-?\d+) \[/.exec(await java.exec(`scoreboard players get ${name} t`));
    result[name] = match ? Number(match[1]) : null;
  }
  return result;
}

async function measure(java: JavaServer, functionDirectory: string) {
  const root = join(java.worldDirectory, "datapacks", "je2be-scenario", "data");
  const write = (path: string, body: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); };
  for (const [name, lines] of Object.entries({ ...FUNCTIONS, ready: ["return 1"] })) write(join(root, "t", functionDirectory, `${name}.mcfunction`), lines.join("\n") + "\n");
  for (const [id, tag] of Object.entries(TAGS)) {
    const [namespace, path] = id.split(":");
    write(join(root, namespace!, "tags", functionDirectory, `${path}.json`), JSON.stringify(tag));
  }
  await java.exec("scoreboard objectives add t dummy");
  const from = java.log.length;
  await java.exec("reload");
  const deadline = Date.now() + 30_000;
  while (!(await java.exec("function t:ready")).startsWith("Running function")) {
    if (Date.now() >= deadline) throw new Error(`reload did not finish:\n${java.log.slice(from).join("\n")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // `minecraft:load` ran during the reload; give `minecraft:tick` time to run if it is loaded.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  const afterReload = await scores(java, [...SCORES, "tick_good"]);
  const ticking = (afterReload.tick_good ?? 0) > 0;
  const commands: Record<string, { output: string; scores: Record<string, number | null> }> = {};
  for (const command of [...CUSTOM.map((id) => `function #${id}`), "function t:tag_caller", "function t:direct_caller", "function t:bad"]) {
    await java.exec("scoreboard players reset * t");
    const output = (await java.exec(command)).replace(/\d+ functions?/, "N functions");
    commands[command] = { output, scores: await scores(java, SCORES) };
  }
  delete afterReload.tick_good;
  const log = java.log.slice(from);
  const errors = log.flatMap((line) => {
    const tag = /Couldn't load tag (\S+) as it is missing following references: (.*)$/.exec(line);
    if (tag) return [`tag ${tag[1]} missing ${tag[2]}`];
    const fn = /Failed to load function (\S+)/.exec(line);
    return fn ? [`function ${fn[1]}`] : [];
  }).sort();
  return { afterReload, ticking, commands, errors };
}

const golden = new URL("./function-tag-missing.java.json", import.meta.url);

describe("function tags that reference unloaded functions (#630)", () => {
  for (const version of [fixedJavaVersion, "1.20.4"]) {
    it(`records Java ${version}`, async () => {
      const source = javaGrammarSources().find((s) => s.version === version)!;
      const grammar = await setupJavaGrammar(source);
      const scenarioVersion: ScenarioJavaVersion | undefined = version === fixedJavaVersion ? undefined : {
        runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory }, packFormat: grammar.packFormat,
        packMinor: grammar.packMinor, functionDirectory: source.functionDirectory,
      };
      const java = await startScenarioJava({ functions: {} }, scenarioVersion);
      let observed: Awaited<ReturnType<typeof measure>>;
      try { observed = await measure(java, source.functionDirectory); } finally { await java.stop(); }
      const all = JSON.parse((() => { try { return readFileSync(golden, "utf8"); } catch { return "{}"; } })()) as Record<string, unknown>;
      if (process.env.JE2BE_RECORD === "1") {
        all[version] = observed;
        writeFileSync(golden, JSON.stringify(all, null, 2) + "\n");
      }
      expect(observed).toEqual(all[version]);
    });
  }
});
