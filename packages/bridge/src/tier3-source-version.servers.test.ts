// 旧版の作品の仕掛けを、作品の版の Java で記録し、変換して BDS で照合できるかを確かめる（#1374）。
// 今のシナリオの BE の照合は固定版のワールドから変換するので、版と有効パックを渡す部分だけをここで組み立てる。
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertWorld, INIT_LOG_MARK, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { describe, expect, it } from "vitest";
import { BedrockServer } from "./bedrock.ts";
import { JavaServer, type JavaStartOptions } from "./java.ts";
import { paths, repoRoot } from "./paths.ts";
import { waitBedrockTicks } from "./poc-kit.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";
import { compareStates } from "./scenario/compare.ts";
import { minimalBlockMapper } from "./scenario/normalize.ts";
import { javaAction, observeJava, runJava, runJavaSetup } from "./scenario/run-java.ts";
import { observeBedrock } from "./scenario/run.ts";
import type { NormalizedState, Scenario } from "./scenario/types.ts";

const stack = (count: number, tag: string) => `{Tags:["t3"],NoGravity:1b,PickupDelay:32767s,Age:-32768s,Item:{id:"minecraft:stone",Count:${count}b,tag:{${tag}:1b}}}`;
const mechanism: Scenario = {
  description: "旧形式のアイテムの鍵を数え、実験的パックのブロックを置く",
  setup: ["scoreboard objectives add t dummy"],
  datapack: { functions: { "t3:check": [
    `summon item 8.5 -58 8.5 ${stack(3, "t3_key")}`,
    `summon item 10.5 -58 8.5 ${stack(1, "t3_other")}`,
    "execute store result score #key t if entity @e[type=item,nbt={Item:{tag:{t3_key:1b}}}]",
    "execute store result score #none t if entity @e[type=item,nbt={Item:{tag:{t3_none:1b}}}]",
    "execute if score #key t matches 1 run setblock 5 -60 5 tuff_bricks",
  ] } },
  actions: [{ commandBlocks: [{ pos: [6, -58, 2], kind: "impulse", facing: "south", alwaysActive: false, command: "function t3:check" }] }],
  play: [{ run: "setblock 6 -58 1 minecraft:redstone_block" }, { ticks: 10 }],
  observe: { scores: ["t"], blocks: [{ from: [5, -60, 5] }] },
};

/** 書き直し。鍵の印をアイテムの tag からエンティティのタグに移す。旧アイテムの tag を持つ召喚は、変換器が未対応として報告する */
const rewritten = [
  "summon item 8.5 -58 8.5 {Tags:[\"t3\",\"t3_key\"],NoGravity:1b,PickupDelay:32767s,Age:-32768s,Item:{id:\"minecraft:stone\",Count:3b}}",
  "summon item 10.5 -58 8.5 {Tags:[\"t3\",\"t3_other\"],NoGravity:1b,PickupDelay:32767s,Age:-32768s,Item:{id:\"minecraft:stone\",Count:1b}}",
  "execute store result score #key t if entity @e[type=item,tag=t3_key]",
  "execute store result score #none t if entity @e[type=item,tag=t3_none]",
  "execute if score #key t matches 1 run setblock 5 -60 5 tuff_bricks",
];

/** 1.20.4 の実験的パック。1 本目の許諾作品が有効にしている */
const EXPERIMENTS = ["bundle", "update_1_21"];
const start = (options: JavaStartOptions = {}) => JavaServer.start({ ...options, initialEnabledPacks: ["vanilla", ...EXPERIMENTS, "file/je2be-scenario"] });

async function sourceVersion() {
  const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === "1.20.4")!);
  return { runtime: grammar, packFormat: grammar.packFormat, packMinor: grammar.packMinor, functionDirectory: grammar.source.functionDirectory };
}

describe("a mechanism of a Java 1.20.4 world", () => {
  it("is recorded by its own version, and its rewrite gives the recorded result on Bedrock", async () => {
    const version = await sourceVersion(), log: string[] = [];
    const work = mkdtempSync(join(tmpdir(), "je2be-tier3-version-"));
    try {
      const java = await startScenarioJava(mechanism.datapack, version, start);
      let expected: NormalizedState;
      try {
        await java.exec("tick freeze");
        await runJavaSetup(java, mechanism, log);
        await loadScenarioDatapack(java, mechanism.datapack!, log, version);
        for (const a of mechanism.actions) await javaAction(java, a, log);
        // 仕掛けを動かす前のワールドを変換元にし、同じサーバーで続きを動かして正解にする
        await java.dump({});
        cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
        for (const a of mechanism.play!) await javaAction(java, a, log, []);
        expected = await observeJava(java, mechanism.observe, log);
      } finally { await java.stop(); }
      expect(expected.scores).toEqual({ t: { "#key": 1, "#none": 0 } });
      expect(JSON.stringify(expected.blocks)).toContain("tuff_bricks");

      writeFileSync(join(work, "java/datapacks/je2be-scenario/data/t3/functions/check.mcfunction"), rewritten.join("\n") + "\n");
      const chunker = (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { chunker: { version: string } }).chunker.version;
      const report = convertWorld(join(work, "java"), join(work, "bedrock"), { java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${chunker}.jar`), rewrite: await rewriteResources() });
      const bds = await BedrockServer.start({ world: join(work, "bedrock"), worldSettings: "preserve" });
      try {
        await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
        expect((await bds.exec("setblock 6 -58 1 redstone_block")).ok).toBe(true);
        await waitBedrockTicks(bds, 20);
        const { diffs, incomparable } = compareStates(expected, await observeBedrock(bds, mechanism.observe, (type, states) => type === "minecraft:tuff_bricks" ? type : minimalBlockMapper(type, states)));
        expect({ diffs, incomparable }, JSON.stringify(report)).toEqual({ diffs: [], incomparable: [] });
      } finally { await bds.stop(); }
    } finally { rmSync(work, { recursive: true, force: true }); }
  });

  it("gives another result without an error when the fixed version runs the same text", async () => {
    // 26.3 も同じ文を受理するが、旧形式のアイテムの tag と Count を無視する
    const { state } = await runJava(mechanism);
    expect(state.scores).toEqual({ t: { "#key": 0, "#none": 0 } });
    expect(JSON.stringify(state.blocks)).not.toContain("tuff_bricks");
  });

  it("cannot be read by its own version without the experimental packs of its world", async () => {
    await expect(runJava(mechanism, await sourceVersion())).rejects.toThrow(/Unknown block type 'minecraft:tuff_bricks'/);
  });
});
