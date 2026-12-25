// 旧版の作品の仕掛けは、作品の版と有効パックの Java で記録しないと正解にならない（#1374）。
// 記録と BDS の照合そのものはシナリオ tier3/legacy-item-key が行う（#1448）。ここでは、固定版や vanilla だけのサーバーでは
// 代わりにならないことと、Java のコマンドで書き直したシナリオ（Tier3 の skill の 6）も同じ正解に通ることを確かめる。
import { describe, expect, it } from "vitest";
import { checkBedrockGolden } from "./scenario/bedrock-golden.ts";
import { checkJavaGolden } from "./scenario/java-golden.ts";
import { scenarioJavaVersion } from "./scenario/java-version.ts";
import { loadScenarios } from "./scenario/load.ts";
import { runJava } from "./scenario/run-java.ts";

const { java, bedrockRewrite, ...mechanism } = loadScenarios().find(({ id }) => id === "tier3/legacy-item-key")!;

describe("a mechanism of a Java 1.20.4 world", () => {
  it("matches the golden data of the original after a rewrite in Java commands, on its own version and on Bedrock", async () => {
    const rewritten = { ...mechanism, java: java!, datapack: { functions: {
      ...bedrockRewrite!.javaFunctions!,
      "t3:count": [
        "execute store result score #key t if entity @e[type=item,tag=t3_key]",
        "execute store result score #none t if entity @e[type=item,tag=t3_none]",
      ],
    } } };
    // 記録し直す指定があっても、書き直しの結果で正解を上書きしない
    await checkJavaGolden(rewritten, undefined, {});
    await checkBedrockGolden(rewritten);
  });

  it("gives another result without an error when the fixed version runs the same text", async () => {
    // 26.3 も同じ文を受理するが、旧形式のアイテムの tag と Count を無視する
    const { state } = await runJava(mechanism);
    expect(state.scores).toEqual({ t: { "#key": 0, "#none": 0 } });
    expect(JSON.stringify(state.blocks)).not.toContain("tuff_bricks");
  });

  it("cannot be read by its own version without the experimental packs of its world", async () => {
    await expect(runJava(mechanism, await scenarioJavaVersion({ version: java!.version }))).rejects.toThrow(/Unknown block type 'minecraft:tuff_bricks'/);
  });
});
