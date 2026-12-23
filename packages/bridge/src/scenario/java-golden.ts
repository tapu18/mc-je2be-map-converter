// シナリオの Java の照合（scenarios.servers.test.ts の java matches the golden data）の本体（#38）。
// ここから import をたどった製品のコードが変わったときだけ、PR の CI で Java の照合を流す（#1331）。
// 範囲は tools/server-test-plan.ts の JAVA_SCENARIO_SOURCES で、tools/server-test-plan.test.ts が一致を確かめる。
//
// 正解データ（<名前>.java.json）と一致するかを確かめる。JE2BE_RECORD=1 のときは記録し直す。
// 正解データがないときは記録する（CI では失敗にする。正解データはコミットしておくこと）。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { paths, repoRoot } from "../paths.ts";
import { readGolden, writeGolden } from "./load.ts";
import { runJava } from "./run-java.ts";
import type { Scenario } from "./types.ts";

/** JE2BE_JAVA_VERSION の版別の記録で使う実行環境。未指定なら固定版 */
function javaRuntime(version: string | undefined) {
  if (!version) return undefined;
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(version)) throw new Error("Invalid Java version");
  const grammar = JSON.parse(readFileSync(join(paths.servers, "grammars", version, "grammar.json"), "utf8")) as { version: string; packFormat: number; packMinor: number; source: { functionDirectory: "function" | "functions" } };
  if (grammar.version !== version) throw new Error("Java version mismatch");
  return { runtime: { java: paths.java, serverDirectory: join(paths.servers, "grammars", version, "server") }, packFormat: grammar.packFormat, packMinor: grammar.packMinor, functionDirectory: grammar.source.functionDirectory };
}

export async function checkJavaGolden(s: Scenario, version: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const fixed = (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } }).java.version;
  const record = env.JE2BE_RECORD === "1";
  const { state, log } = await runJava(s, javaRuntime(version));
  const golden = readGolden(s, undefined, version);
  if (version && !record && !golden) throw new Error(`${s.id}: Java ${version} の正解データがない`);
  if (record || !golden) {
    if (!golden && env.CI === "true") throw new Error(`${s.id}: 正解データがない。JE2BE_RECORD=1 で記録してコミットすること`);
    writeGolden(s, { java: version ?? fixed, state }, undefined, version);
    return;
  }
  expect(golden.java).toBe(version ?? fixed);
  expect(state, `Java の結果が正解データと違う（Java のバージョンが変わったなら記録し直す）\n${log.join("\n")}`).toEqual(golden.state);
}
