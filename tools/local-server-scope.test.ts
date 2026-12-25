import { globSync } from "node:fs";
import { expect, it } from "vitest";
import { localScopeWarning } from "./local-server-scope.ts";
import { GROUPS } from "./server-test-groups.ts";
import { loadScenarios } from "../packages/bridge/src/scenario/load.ts";

const scenarioSuite = GROUPS.scenarios!;

it("stays quiet for the tests a change touches directly", () => {
  expect(localScopeWarning(["packages/runtime-host/src/host.servers.test.ts", "packages/runtime-host/src/persistence.servers.test.ts"], {})).toBeUndefined();
  expect(localScopeWarning(scenarioSuite, { JE2BE_SCENARIO_IDS: '["datapack/entity-nbt-write","datapack/execute-context"]' })).toBeUndefined();
  expect(localScopeWarning(GROUPS.playtest!, { JE2BE_PLAYTEST_IDS: '["convert/gimmick-vault"]' })).toBeUndefined();
});

it("points every scenario, every button test and a whole package to ci:full", () => {
  expect(localScopeWarning(scenarioSuite, {})).toMatch(new RegExp(`シナリオ ${loadScenarios().length} 件.*ci:full`));
  // Skipping the Java side shortens the estimate but does not make the whole set local.
  expect(localScopeWarning(scenarioSuite, { JE2BE_SCENARIO_SKIP_JAVA: JSON.stringify(loadScenarios().map(({ id }) => id)) })).toContain("ci:full");
  expect(localScopeWarning(GROUPS.playtest!, {})).toContain("ci:full");
  const runtimeHost = globSync("packages/runtime-host/src/**/*.servers.test.ts");
  expect(localScopeWarning(runtimeHost, {})).toContain(`${runtimeHost.length} ファイル`);
});
