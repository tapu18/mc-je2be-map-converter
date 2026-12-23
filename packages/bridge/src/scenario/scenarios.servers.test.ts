// 正解データのシナリオ（scenarios/）を両エディションで実行して比べる（#38）。
//
// - Java：正解データ（<名前>.java.json）と一致するかを確かめる（java-golden.ts）。
//   PR の CI では、シナリオ・検証基盤・版と、Java 側が使う製品のコードが変わらなければ省く（JE2BE_SCENARIO_SKIP_JAVA、#1331）。
// - BE：正解データと比べる（bedrock-golden.ts）。省く指定があっても常に流し、正解データがなければ失敗する。
import { describe, it } from "vitest";
import { checkBedrockGolden, scenarioChecks } from "./bedrock-golden.ts";
import { checkJavaGolden } from "./java-golden.ts";
import { loadScenarios, selectScenarios } from "./load.ts";

const version = process.env.JE2BE_JAVA_VERSION;
const { selected, skipJava } = selectScenarios(loadScenarios());

for (const s of selected) {
  describe(`scenario ${s.id}`, () => {
    for (const check of scenarioChecks(s, skipJava, version)) {
      if (check.kind === "java") it("java matches the golden data", () => checkJavaGolden(s, version));
      else if (check.kind === "bedrock") it("bedrock matches the golden data", () => checkBedrockGolden(s));
      else it.skip(check.name, () => {});
    }
  });
}
