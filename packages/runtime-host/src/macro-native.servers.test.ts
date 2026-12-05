import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadScenarios, readGolden } from "../../bridge/src/scenario/load.ts";
import { runBedrockRuntimeActions } from "../../bridge/src/scenario/load-tick.ts";
import { repoRoot } from "../../bridge/src/paths.ts";

it("executes native macro tag/tp and diagnoses unsupported macro terminals in the product pack", async () => {
  const scenario = loadScenarios().find(s => s.id === "datapack/macro-shapes")!;
  const {java} = JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as {java: {version: string}};
  const {state, log} = await runBedrockRuntimeActions(scenario, java.version);
  const golden = readGolden(scenario)!.state;
  expect(state.entities).toEqual(golden.entities);
  expect(state.entityPoses).toEqual(golden.entityPoses);
  expect(state.storage?.["m2:shapes"]).toEqual(golden.storage?.["m2:shapes"]);
  const warnings = log.filter(line => line.includes("fails without a BE command"));
  expect(warnings, warnings.join("\n")).toHaveLength(3);
  expect(warnings.some(line => line.includes("team の実行時書き換えは未対応"))).toBe(true);
  expect(warnings.some(line => line.includes("random の実行時書き換えは未対応"))).toBe(true);
  expect(warnings.some(line => line.includes("bossbar の実行時書き換えは未対応"))).toBe(true);
});
