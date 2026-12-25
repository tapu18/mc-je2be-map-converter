// 1.20.4 の書き方の `nbt=`（落下ブロックの `BlockState:{Name,Properties}`、marker の data、active_effects）を Java 1.20.4 で記録し、変換して BDS で照合する（#1423）。
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectWarnings, convertWorld, INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { expect, it } from "vitest";
import { BedrockServer } from "./bedrock.ts";
import { paths, repoRoot } from "./paths.ts";
import { waitBedrockTicks } from "./poc-kit.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { compareStates } from "./scenario/compare.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";
import { minimalBlockMapper } from "./scenario/normalize.ts";
import { javaAction, observeJava, runJavaSetup } from "./scenario/run-java.ts";
import { observeBedrock } from "./scenario/run.ts";
import type { NormalizedState, Scenario } from "./scenario/types.ts";

/** 名前、セレクタの前半、条件、Java 1.20.4 で条件に合う数と合わない数 */
type Condition = [name: string, selector: string, filter: string, matches: number, others: number];
const falling = "type=minecraft:falling_block", marker = "type=minecraft:marker,tag=lever", mob = "tag=mob";
const conditions: Condition[] = [
  ["sand", falling, '{BlockState:{Name:"minecraft:sand"}}', 2, 4],
  ["red_sand", falling, '{BlockState:{Name:"minecraft:red_sand"}}', 1, 5],
  ["powder", falling, '{BlockState:{Name:"minecraft:gray_concrete_powder"}}', 1, 5],
  ["log", falling, '{BlockState:{Name:"minecraft:oak_log"}}', 2, 4],
  ["log_x", falling, '{BlockState:{Name:"minecraft:oak_log",Properties:{axis:"x"}}}', 1, 5],
  ["log_y", falling, '{BlockState:{Name:"minecraft:oak_log",Properties:{axis:"y"}}}', 1, 5],
  ["stateless", falling, '{BlockState:{Name:"minecraft:sand",Properties:{}}}', 0, 6],
  ["count", marker, "{data:{count:0b}}", 1, 2],
  ["timer", marker, "{data:{timer:0b}}", 1, 2],
  ["levitation", mob, '{active_effects:[{id:"minecraft:levitation"}]}', 1, 1],
  ["speed", mob, '{active_effects:[{id:"minecraft:speed"}]}', 0, 2],
];

const scenario: Scenario = {
  description: "1.20.4 の書き方の nbt= セレクタ",
  setup: ["scoreboard objectives add t dummy", "gamerule doMobSpawning false", "fill 2 -61 2 40 -61 20 minecraft:stone",
    "summon pig 30.5 -60 12.5 {Tags:[mob,up]}", "summon pig 34.5 -60 12.5 {Tags:[mob]}",
    "summon marker 30 -60 16 {Tags:[lever],data:{count:0b}}"],
  datapack: { functions: {
    "t:start": [
      "setblock 10 -10 10 minecraft:sand", "setblock 12 -10 10 minecraft:red_sand", "setblock 14 -10 10 minecraft:gray_concrete_powder",
      'summon falling_block 16.5 -10 10.5 {BlockState:{Name:"minecraft:sand"}}',
      'summon falling_block 18.5 -10 10.5 {BlockState:{Name:"minecraft:oak_log"}}',
      'summon falling_block 20.5 -10 10.5 {BlockState:{Name:"minecraft:oak_log",Properties:{axis:"x"}}}',
      "summon marker 30 -60 18 {Tags:[lever],data:{timer:0b}}", "summon marker 30 -60 20 {Tags:[lever],data:{count:1b,timer:1b}}",
      "effect give @e[tag=up] minecraft:levitation 20 255 false",
      "schedule function t:check 8t",
    ],
    "t:check": [
      ...conditions.flatMap(([name, selector, filter]) => [
        `execute store result score #${name} t if entity @e[${selector},nbt=${filter}]`,
        `execute store result score #not_${name} t if entity @e[${selector},nbt=!${filter}]`]),
      // 許諾作品と同じ形
      'kill @e[type=minecraft:falling_block,nbt={BlockState:{Name:"minecraft:sand"}}]',
      'kill @e[type=minecraft:falling_block,nbt={BlockState:{Name:"minecraft:red_sand"}}]',
      `execute store result score #left t if entity @e[${falling}]`,
      "execute as @e[tag=up] if entity @s[nbt={active_effects:[{id:\"minecraft:levitation\"}]}] run scoreboard players set #up t 1",
      "kill @e[type=minecraft:marker,tag=lever,nbt={data:{timer:0b}}]",
      `execute store result score #levers t if entity @e[${marker}]`,
      "effect clear @e[tag=up]",
    ],
  } },
  actions: [{ commandBlocks: [{ pos: [6, -58, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function t:start" }] }],
  play: [{ run: "setblock 6 -58 1 minecraft:redstone_block" }, { ticks: 15 }],
  observe: { scores: ["t"] },
};

it("reads the fields of nbt= like Java 1.20.4", async () => {
  const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === "1.20.4")!);
  const version = { runtime: grammar, packFormat: grammar.packFormat, packMinor: grammar.packMinor, functionDirectory: grammar.source.functionDirectory };
  const work = mkdtempSync(join(tmpdir(), "je2be-nbt-legacy-")), log: string[] = [];
  try {
    const java = await startScenarioJava(scenario.datapack, version);
    let expected: NormalizedState;
    try {
      await java.exec("tick freeze");
      await runJavaSetup(java, scenario, log);
      await loadScenarioDatapack(java, scenario.datapack!, log, version);
      for (const action of scenario.actions) await javaAction(java, action, log);
      await java.dump({});
      cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
      for (const action of scenario.play!) await javaAction(java, action, log, []);
      expected = await observeJava(java, scenario.observe, log);
    } finally { await java.stop(); }
    expect(expected.scores).toEqual({ t: {
      ...Object.fromEntries(conditions.flatMap(([name, , , matches, others]) => [[`#${name}`, matches], [`#not_${name}`, others]])), "#left": 3, "#up": 1, "#levers": 2,
    } });

    const chunker = (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } }).chunker.version;
    const report = convertWorld(join(work, "java"), join(work, "bedrock"), {
      java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${chunker}.jar`), rewrite: await rewriteResources(),
    });
    expect(collectWarnings(report).filter(warning => warning.severity === "action")).toEqual([]);
    const bds = await BedrockServer.start({ world: join(work, "bedrock"), worldSettings: "preserve" });
    try {
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      expect((await bds.exec("setblock 6 -58 1 redstone_block")).ok).toBe(true);
      await waitBedrockTicks(bds, 25);
      const { diffs, incomparable } = compareStates(expected, await observeBedrock(bds, scenario.observe, minimalBlockMapper));
      expect({ diffs, incomparable }, bds.log.filter(line => line.includes("[je2be]")).join("\n")).toEqual({ diffs: [], incomparable: [] });
    } finally { await bds.stop(); }
  } finally { rmSync(work, { recursive: true, force: true }); }
});
