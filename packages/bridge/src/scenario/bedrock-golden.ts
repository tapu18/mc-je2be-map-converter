// シナリオの BE の照合（scenarios.servers.test.ts の bedrock matches the golden data）の本体（#38）。
// 正解データと比べる。シナリオの knownDiffs にない差分があれば失敗。knownDiffs にあるのに差分がなければ、
// 古い記載として失敗にする（直ったら消す）。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { repoRoot } from "../paths.ts";
import { assessComparison, formatDiffs, unexpectedDiffs } from "./compare.ts";
import { readGolden, scenariosDir } from "./load.ts";
import { runBedrockLoadTick, runBedrockRuntimeActions, runBedrockTickEnd } from "./load-tick.ts";
import { runBedrock } from "./run.ts";
import type { Scenario } from "./types.ts";

export type ScenarioCheck = { kind: "java" } | { kind: "bedrock" } | { kind: "skip"; name: string };

/**
 * シナリオ 1 件で登録する照合。Java の照合は skipJava にあれば skip として報告に残す（#1331）。
 * BE の照合は skipJava によらず登録する。版別の記録（version）は Java だけ。
 */
export function scenarioChecks(s: Scenario, skipJava: ReadonlySet<string>, version?: string): ScenarioCheck[] {
  const java: ScenarioCheck = s.id !== undefined && skipJava.has(s.id)
    ? { kind: "skip", name: "java matches the golden data（PR で Java 側の前提が変わらないため省略。#1331）" }
    : { kind: "java" };
  if (version) return [java];
  return [java, s.bedrockPending ? { kind: "skip", name: `bedrock 未実行（${s.bedrockPending}）` } : { kind: "bedrock" }];
}

export async function checkBedrockGolden(s: Scenario, dir = scenariosDir): Promise<void> {
  const golden = readGolden(s, dir);
  if (!golden) throw new Error(`${s.id}: 正解データがない`);
  const fixed = (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } }).java.version;
  const { state, log } = await (s.bedrockRuntime === "load-tick" ? runBedrockLoadTick(s, fixed)
    : s.bedrockRuntime === "actions" ? runBedrockRuntimeActions(s, fixed)
    : s.bedrockRuntime === "tick-end" ? runBedrockTickEnd(s, fixed) : runBedrock(s));
  if (s.play && !s.requiredObservations?.length) throw new Error(`${s.id}: 変換の受け入れ確認には requiredObservations が必要`);
  const result = assessComparison(golden.state, state, s.requiredObservations, s.knownDiffs);
  const unexpected = unexpectedDiffs(result, s.knownDiffs);
  const stale = Object.keys(s.knownDiffs ?? {}).filter((p) => !result.diffs.some((d) => d.path === p));
  if (result.incomparable.length) console.log(`${s.id}: 比べられなかった値（ID 対応なし）\n  ${result.incomparable.join("\n  ")}`);
  console.log(`${s.id}: ${JSON.stringify({ required: result.required, knownDifferences: result.diffs.length - unexpected.length, incomparable: result.incomparable.length, completeMatch: result.completeMatch })}`);
  expect(result.passed, `必須観測の不足・比較不能・差分\n${JSON.stringify(result.checks)}\n${formatDiffs(unexpected)}`).toBe(true);
  expect(unexpected, `説明のない差分\n${formatDiffs(unexpected)}\n${log.join("\n")}`).toEqual([]);
  expect(stale, "knownDiffs にあるが、もう差分がない（消すこと）").toEqual([]);
}
