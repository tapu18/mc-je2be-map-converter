import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { convertWorld, INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { paths, repoRoot } from "./paths.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { loadScenarioDatapack, startScenarioJava, type ScenarioJavaVersion } from "./scenario/datapack.ts";

const add = (name: string) => `scoreboard players add #${name} r 1`;
// Java 1.20.4 reads each line, and the converter cannot bring any of them to 26.3. In Java too they change no score here.
const tagWrite = 'data modify entity @e[type=item,tag=none,limit=1] Item.tag.HideFlags set value 1';
const tagFilter = 'execute if data entity @e[type=item,tag=none,limit=1] {Item:{id:"minecraft:barrier",tag:{entity:"item"}}} run ';
const blockState = 'execute if data entity @e[type=block_display,tag=none,limit=1] {block_state:{Properties:{powered:"false"}}} run ';
const UNCONVERTED: [id: string, line: number][] = [["p:main", 2], ["p:main", 4], ["p:main", 6], ["p:returns", 2], ["p:tick", 2]];
const functions = {
  "p:main": [
    add("before"), tagWrite, add("after_write"), tagFilter + add("matched"), add("after_filter"), blockState + add("matched"),
    add("after_state"), "function p:returns", add("after_call"),
  ],
  "p:returns": [add("returns"), `return run ${tagWrite}`, add("past_return")],
  "p:tick": ["execute unless score #ticked r matches 1.. run scoreboard players set #tick_started r 1", tagWrite, "scoreboard players set #ticked r 1"],
};

it("runs the other lines of 1.20.4 functions with lines that have no 26.3 form, as Java does (#1384)", async () => {
  const source = javaGrammarSources().find(source => source.version === "1.20.4")!;
  const grammar = await setupJavaGrammar(source);
  const version: ScenarioJavaVersion = {
    runtime: { java: grammar.java, serverDirectory: grammar.serverDirectory }, packFormat: grammar.packFormat,
    packMinor: grammar.packMinor, functionDirectory: source.functionDirectory,
  };
  const names = ["before", "after_write", "after_filter", "after_state", "after_call", "matched", "returns", "past_return", "tick_started", "ticked"].map(name => `#${name}`);
  const press = "setblock 2 -58 1 redstone_block";
  const work = mkdtempSync(join(tmpdir(), "je2be-unconverted-"));
  try {
    const expected: Record<string, number> = {};
    const java = await startScenarioJava({ functions: {} }, version);
    try {
      await java.exec("forceload add 0 0");
      await java.exec("scoreboard objectives add r dummy");
      await java.exec('setblock 2 -58 2 command_block[facing=south]{Command:"function p:main"}');
      await loadScenarioDatapack(java, { functions }, [], version);
      await java.dump({});
      cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
      // The tick tag comes after the copy, so the saved scores do not hold its result.
      const tags = { "minecraft:tick": { values: ["p:tick"] } };
      await loadScenarioDatapack(java, { functions, functionTags: tags }, [], version);
      cpSync(join(java.worldDirectory, "datapacks"), join(work, "java", "datapacks"), { recursive: true });
      expect(await java.exec(press)).toContain("Changed the block");
      const score = async (name: string) => / has (-?\d+) \[/.exec(await java.exec(`scoreboard players get ${name} r`))?.[1];
      await expect.poll(() => score("#after_call"), { timeout: 10_000 }).toBe("1");
      await expect.poll(() => score("#ticked"), { timeout: 10_000 }).toBe("1");
      for (const name of names) { const value = await score(name); if (value !== undefined) expected[name] = Number(value); }
    } finally { await java.stop(); }
    expect(expected).toEqual({
      "#before": 1, "#after_write": 1, "#after_filter": 1, "#after_state": 1, "#after_call": 1, "#returns": 1, "#tick_started": 1, "#ticked": 1,
    });

    const { chunker } = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } };
    const report = convertWorld(join(work, "java"), join(work, "bedrock"), {
      java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${chunker.version}.jar`), rewrite: await rewriteResources(),
    });
    expect(report.datapacks.diagnostics.map(({ path, reason }) => [path, /^\d[\d.]* → /.test(reason)])).toEqual(expect.arrayContaining(
      UNCONVERTED.map(([id, line]) => [`data/p/functions/${id.slice(2)}.mcfunction:${line}`, true])));
    expect(report.datapacks.diagnostics).toHaveLength(UNCONVERTED.length);
    expect(report.commands?.chains).toEqual([expect.objectContaining({ status: "runtime" })]);

    const bds = await BedrockServer.start({ world: join(work, "bedrock"), worldSettings: "preserve", tickingArea: false });
    try {
      const scores = async () => {
        const { result } = await bds.request<{ objective: string; scores: { participant: string; score: number }[] }[]>("scores");
        return Object.fromEntries(result?.find(row => row.objective === "r")?.scores.map(({ participant, score }) => [participant, score]) ?? []);
      };
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "generated init pack");
      expect((await bds.exec("tickingarea add circle 2 -58 2 1 unconverted")).ok).toBe(true);
      await expect.poll(async () => (await bds.request("loaded", { pos: [2, -58, 2] })).result, { timeout: 10_000 }).toBe(true);
      expect((await bds.exec(press)).ok).toBe(true);
      await expect.poll(async () => (await scores())["#after_call"], { timeout: 30_000 }).toBe(1);
      await expect.poll(scores, { timeout: 10_000 }).toEqual(expected);
      for (const [id, line] of UNCONVERTED) expect(bds.log.some(l => l.includes(`UNSUPPORTED function ${id} line ${line}`)), `${id}:${line}`).toBe(true);
    } finally { await bds.stop(); }
  } finally { rmSync(work, { recursive: true, force: true }); }
});
