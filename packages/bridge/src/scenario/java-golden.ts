// シナリオの Java の照合（scenarios.servers.test.ts の java matches the golden data）の本体（#38）。
// ここから import をたどった製品のコードが変わったときだけ、PR の CI で Java の照合を流す（#1331）。
// 範囲は tools/server-test-plan.ts の JAVA_SCENARIO_SOURCES で、tools/server-test-plan.test.ts が一致を確かめる。
//
// 正解データ（<名前>.java.json）と一致するかを確かめる。JE2BE_RECORD=1 のときは記録し直す。
// 正解データがないときは記録する（CI では失敗にする。正解データはコミットしておくこと）。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { repoRoot } from "../paths.ts";
import { scenarioJavaVersion } from "./java-version.ts";
import { readGolden, writeGolden } from "./load.ts";
import { runJava } from "./run-java.ts";
import type { Scenario } from "./types.ts";

/** version は JE2BE_JAVA_VERSION の版別の記録。未指定なら、シナリオの版（java）か固定版 */
export async function checkJavaGolden(s: Scenario, version: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const fixed = (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } }).java.version;
  const record = env.JE2BE_RECORD === "1";
  const { state, log } = await runJava(s, await scenarioJavaVersion(version ? { version } : s.java, !!s.players?.length));
  const recorded = version ?? s.java?.version ?? fixed;
  const golden = readGolden(s, undefined, version);
  if (version && !record && !golden) throw new Error(`${s.id}: Java ${version} の正解データがない`);
  if (record || !golden) {
    if (!golden && env.CI === "true") throw new Error(`${s.id}: 正解データがない。JE2BE_RECORD=1 で記録してコミットすること`);
    writeGolden(s, { java: recorded, state }, undefined, version);
    return;
  }
  expect(golden.java).toBe(recorded);
  expect(state, `Java の結果が正解データと違う（Java のバージョンが変わったなら記録し直す）\n${log.join("\n")}`).toEqual(golden.state);
}
