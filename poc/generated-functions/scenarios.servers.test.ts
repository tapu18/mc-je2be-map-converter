import { afterEach, describe, expect, it, vi } from "vitest";
import { BedrockServer } from "@je2be/bridge";
import { checkBedrockGolden } from "../../packages/bridge/src/scenario/bedrock-golden.ts";
import { loadScenarios } from "../../packages/bridge/src/scenario/load.ts";
import { compareWorld } from "./compare-world.ts";
import { installInWorld } from "./install.ts";

/** Java の記録がある既存のシナリオのうち、関数が生成コード・クロージャになるもの。`JE2BE_GENERATED_SCENARIOS=all` で全部を流す。 */
const quick = ["datapack/score-operations", "datapack/storage-forms", "datapack/execute-order", "datapack/calls"];
const all = [...quick, "datapack/score-multiple-sources", "datapack/score-selector-holders", "datapack/score-wildcard", "datapack/storage-paths", "datapack/execute-conditions", "datapack/execute-context",
  "datapack/execute-score-holders", "datapack/execute-anchor", "datapack/execute-fork-entity-reads", "datapack/execute-block-tag", "datapack/function-no-return", "datapack/schedule-tick-order", "datapack/gimmick-door", "datapack/gimmick-quest", "datapack/command-block-tick"];
const chosen = process.env.JE2BE_GENERATED_SCENARIOS === "all" ? all : quick;

afterEach(() => { vi.restoreAllMocks(); });
// 方式ごとに分けて流せる。
const forms = (["generated", "closure"] as const).filter(form => (process.env.JE2BE_GENERATED_FORM ?? form) === form);
describe.each(forms)("%s functions against the Java records", form => {
  const scenarios = loadScenarios();
  for (const id of chosen) it(id, async () => {
    const scenario = scenarios.find(one => one.id === id)!;
    const start = BedrockServer.start.bind(BedrockServer);
    let server: BedrockServer | undefined, report = "";
    // シナリオの実行は変換したワールドで BDS を起動する。その直前に、使い捨てのワールドだけを書き換える。
    vi.spyOn(BedrockServer, "start").mockImplementation(async options => {
      // 変換したデータパックの全関数を、Script API のないホストでも解釈と比べる（失敗の報告を含む）。
      const {functions, reports, same, differences} = await compareWorld(options!.world!);
      expect(same[form], JSON.stringify(differences)).toBe(functions);
      const {kinds, refused, reasons} = await installInWorld(options!.world!, form);
      report = JSON.stringify({functions, reports, kinds, refused: refused.map(({reason, lines}) => `${reason}（${lines} 行）`), reasons});
      return server = await start(options);
    });
    await checkBedrockGolden(scenario);
    console.log(`${form} ${id}: ${report}`);
    expect(server!.log.filter(line => line.includes("[generated-functions] entered"))).toHaveLength(1);
  });
});
