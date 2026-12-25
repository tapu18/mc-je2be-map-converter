// 省く指定（JE2BE_SCENARIO_SKIP_JAVA）があっても BE の照合が全件動き、正解データがなければ失敗する（#1331）
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkBedrockGolden, scenarioChecks } from "./bedrock-golden.ts";
import { loadScenarios, selectScenarios } from "./load.ts";
import type { Scenario } from "./types.ts";

const scenario = (id: string, extra: Partial<Scenario> = {}) => ({ id, setup: [], actions: [], observe: {}, ...extra }) as Scenario & { id: string };

it("registers every BE check even when all Java checks are skipped", () => {
  const scenarios = loadScenarios();
  const ids = scenarios.map(({ id }) => id);
  const env = { JE2BE_SCENARIO_IDS: JSON.stringify(ids), JE2BE_SCENARIO_SKIP_JAVA: JSON.stringify(ids) };
  const { selected, skipJava } = selectScenarios(scenarios, env);
  expect(selected).toEqual(scenarios);
  const checks = selected.map((s) => ({ s, checks: scenarioChecks(s, skipJava) }));
  for (const { s, checks: list } of checks) {
    expect(list[0], s.id).toMatchObject({ kind: "skip" });
    expect(list[1], s.id).toEqual(s.bedrockPending ? { kind: "skip", name: `bedrock 未実行（${s.bedrockPending}）` } : { kind: "bedrock" });
  }
  // 指定がなければ Java も流す
  expect(scenarioChecks(scenario("a"), selectScenarios([scenario("a")], {}).skipJava)).toEqual([{ kind: "java" }, { kind: "bedrock" }]);
  // 版別の記録は Java だけ
  expect(scenarioChecks(scenario("a"), new Set())).toHaveLength(2);
  expect(scenarioChecks(scenario("a"), new Set(), "1.20.6")).toEqual([{ kind: "java" }]);
  // 作品の版のシナリオは、ほかの版では記録しない
  expect(scenarioChecks(scenario("a", { java: { version: "1.20.4" } }), new Set())).toEqual([{ kind: "java" }, { kind: "bedrock" }]);
  expect(scenarioChecks(scenario("a", { java: { version: "1.20.4" } }), new Set(), "1.20.6")).toMatchObject([{ kind: "skip" }]);
});

it("rejects skip lists outside the selected scenarios or combined with versioned recording", () => {
  const all = [scenario("a"), scenario("b")];
  expect([...selectScenarios(all, { JE2BE_SCENARIO_IDS: '["a"]', JE2BE_SCENARIO_SKIP_JAVA: '["a"]' }).skipJava]).toEqual(["a"]);
  expect(() => selectScenarios(all, { JE2BE_SCENARIO_IDS: '["a"]', JE2BE_SCENARIO_SKIP_JAVA: '["b"]' })).toThrow(/unselected/);
  expect(() => selectScenarios(all, { JE2BE_SCENARIO_SKIP_JAVA: '["c"]' })).toThrow(/unselected/);
  expect(() => selectScenarios(all, { JE2BE_SCENARIO_SKIP_JAVA: "[]" })).toThrow(/Invalid/);
  expect(() => selectScenarios(all, { JE2BE_SCENARIO_SKIP_JAVA: '["a"]', JE2BE_JAVA_VERSION: "1.20.6" })).toThrow(/JE2BE_JAVA_VERSION/);
  expect(() => selectScenarios(all, { JE2BE_SCENARIO_IDS: '["a","c"]' })).toThrow(/Invalid scenario selection/);
});

it("rejects golden data that another Java version recorded (#1448)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-golden-version-"));
  try {
    writeFileSync(join(dir, "a.java.json"), JSON.stringify({ java: "26.3", state: {} }));
    await expect(checkBedrockGolden(scenario("a", { java: { version: "1.20.4" } }), dir)).rejects.toThrow(/26\.3 .*1\.20\.4/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("fails the BE check of a scenario without golden data before starting a server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-no-golden-"));
  try {
    await expect(checkBedrockGolden(scenario("scores/missing"), dir)).rejects.toThrow("scores/missing: 正解データがない");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
