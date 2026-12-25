// 26.2 以前の表示エンティティの `{block_state:{Name,Properties}}` の条件を、Java 1.20.4 で記録し、変換して BDS で照合する（#1419）。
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

const display = (tag: string, block: string) => `summon block_display 8 -58 8 {Tags:["${tag}"],block_state:${block}}`;
const button = "minecraft:stone_button";

/** 名前、対象のタグ、条件、Java 1.20.4 の結果 */
const conditions: [name: string, tag: string, filter: string, matches: 0 | 1][] = [
  ["same", "wall", `{block_state:{Name:"${button}",Properties:{face:"wall",facing:"east",powered:"true"}}}`, 1],
  ["omitted_state", "wall", `{block_state:{Name:"${button}",Properties:{face:"wall",facing:"east"}}}`, 1],
  ["omitted_states", "wall", `{block_state:{Name:"${button}"}}`, 1],
  ["empty_states", "wall", `{block_state:{Name:"${button}",Properties:{}}}`, 1],
  ["other_state", "wall", `{block_state:{Name:"${button}",Properties:{face:"wall",facing:"west"}}}`, 0],
  ["other_block", "wall", `{block_state:{Name:"minecraft:polished_blackstone_button",Properties:{face:"wall",facing:"east"}}}`, 0],
  ["other_block_only", "wall", '{block_state:{Name:"minecraft:stone"}}', 0],
  ["unknown_state", "wall", `{block_state:{Name:"${button}",Properties:{axis:"x"}}}`, 0],
  ["byte_state", "wall", `{block_state:{Name:"${button}",Properties:{powered:1b}}}`, 0],
  ["no_namespace", "wall", '{block_state:{Name:"stone_button"}}', 0],
  ["with_tag", "wall", `{Tags:["wall"],block_state:{Name:"${button}",Properties:{face:"wall"}}}`, 1],
  ["then_state", "wall", `{block_state:{Name:"${button}"}}.block_state.Properties{facing:"east"}`, 1],
  ["then_other_state", "wall", `{block_state:{Name:"${button}"}}.block_state.Properties{facing:"west"}`, 0],
  // 召喚で省いた状態は既定値になる
  ["default_state", "plain", `{block_state:{Name:"${button}",Properties:{face:"wall",facing:"north"}}}`, 1],
  ["default_other", "plain", `{block_state:{Name:"${button}",Properties:{face:"floor"}}}`, 0],
  ["default_name", "plain", `{block_state:{Name:"${button}"}}`, 1],
  ["set_default", "set", `{block_state:{Name:"${button}",Properties:{face:"floor",facing:"north"}}}`, 1],
  ["set_other", "set", `{block_state:{Name:"${button}",Properties:{face:"floor",facing:"south"}}}`, 0],
  // 状態のないブロック
  ["stateless", "stone", '{block_state:{Name:"minecraft:stone"}}', 1],
  ["stateless_empty", "stone", '{block_state:{Name:"minecraft:stone",Properties:{}}}', 0],
  ["stateless_other", "stone", '{block_state:{Name:"minecraft:dirt"}}', 0],
  // 変換前から置かれていた表示エンティティ
  ["saved_state", "saved", `{block_state:{Name:"${button}",Properties:{face:"ceiling",facing:"north"}}}`, 1],
  ["saved_other", "saved", `{block_state:{Name:"${button}",Properties:{face:"floor"}}}`, 0],
  ["saved_name", "saved", `{block_state:{Name:"${button}"}}`, 1],
];

const scenario: Scenario = {
  description: "旧形式の block_state の条件",
  setup: ["scoreboard objectives add t dummy", display("saved", `{Name:"${button}",Properties:{face:"ceiling"}}`)],
  datapack: { functions: { "t:check": [
    display("wall", `{Name:"${button}",Properties:{face:"wall",facing:"east",powered:"true"}}`),
    display("plain", `{Name:"${button}"}`),
    display("set", '{Name:"minecraft:stone"}'),
    display("stone", '{Name:"minecraft:stone"}'),
    `data modify entity @e[tag=set,limit=1] block_state set value {Name:"${button}",Properties:{face:"floor"}}`,
    ...conditions.map(([name, tag, filter]) => `execute store success score #${name} t if data entity @e[tag=${tag},limit=1] ${filter}`),
    ...conditions.map(([name, tag, filter]) => `execute store success score #not_${name} t unless data entity @e[tag=${tag},limit=1] ${filter}`),
    // 許諾作品と同じ形：条件に合った表示エンティティの位置にブロックを置く
    `execute as @e[tag=wall] at @s if data entity @s {block_state:{Name:"${button}",Properties:{face:"wall",facing:"east"}}} run setblock 5 -60 5 minecraft:gold_block`,
    `execute as @e[tag=wall] at @s if data entity @s {block_state:{Name:"${button}",Properties:{face:"wall",facing:"west"}}} run setblock 5 -60 7 minecraft:gold_block`,
  ] } },
  actions: [{ commandBlocks: [{ pos: [6, -58, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function t:check" }] }],
  play: [{ run: "setblock 6 -58 1 minecraft:redstone_block" }, { ticks: 10 }],
  observe: { scores: ["t"], blocks: [{ from: [5, -60, 5], to: [5, -60, 7] }] },
};

it("tests the block of a display like Java 1.20.4", async () => {
  const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === "1.20.4")!);
  const version = { runtime: grammar, packFormat: grammar.packFormat, packMinor: grammar.packMinor, functionDirectory: grammar.source.functionDirectory };
  const work = mkdtempSync(join(tmpdir(), "je2be-display-filter-")), log: string[] = [];
  try {
    const java = await startScenarioJava(scenario.datapack, version);
    let expected: NormalizedState;
    try {
      await java.exec("tick freeze");
      await runJavaSetup(java, scenario, log);
      await loadScenarioDatapack(java, scenario.datapack!, log, version);
      for (const action of scenario.actions) await javaAction(java, action, log);
      // 仕掛けを動かす前のワールドを変換元にし、同じサーバーで続きを動かして正解にする
      await java.dump({});
      cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
      for (const action of scenario.play!) await javaAction(java, action, log, []);
      expected = await observeJava(java, scenario.observe, log);
    } finally { await java.stop(); }
    expect(expected.scores).toEqual({ t: Object.fromEntries(conditions.flatMap(([name, , , matches]) => [[`#${name}`, matches], [`#not_${name}`, 1 - matches]])) });

    const chunker = (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } }).chunker.version;
    const report = convertWorld(join(work, "java"), join(work, "bedrock"), {
      java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${chunker}.jar`), rewrite: await rewriteResources(),
    });
    expect(collectWarnings(report).filter(warning => warning.severity === "action")).toEqual([]);
    const bds = await BedrockServer.start({ world: join(work, "bedrock"), worldSettings: "preserve" });
    try {
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      expect((await bds.exec("setblock 6 -58 1 redstone_block")).ok).toBe(true);
      await waitBedrockTicks(bds, 20);
      const { diffs, incomparable } = compareStates(expected, await observeBedrock(bds, scenario.observe, (type, states) => type === "minecraft:gold_block" ? type : minimalBlockMapper(type, states)));
      expect({ diffs, incomparable }).toEqual({ diffs: [], incomparable: [] });
    } finally { await bds.stop(); }
  } finally { rmSync(work, { recursive: true, force: true }); }
});
