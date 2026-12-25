// シナリオの BE の照合（scenarios.servers.test.ts の bedrock matches the golden data）の本体（#38）。
// 正解データと比べる。シナリオの knownDiffs にない差分があれば失敗。knownDiffs にあるのに差分がなければ、
// 古い記載として失敗にする（直ったら消す）。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import type { MappingTables } from "@je2be/core";
import { repoRoot } from "../paths.ts";
import { geyserBlockMapper } from "../playtest.ts";
import { rewriteResources } from "../rewrite-resources.ts";
import { assessComparison, formatDiffs, unexpectedDiffs } from "./compare.ts";
import { readGolden, scenariosDir } from "./load.ts";
import { runBedrockLoadTick, runBedrockRuntimeActions, runBedrockTickEnd } from "./load-tick.ts";
import { currentJavaBlocks, minimalBlockMapper, type BedrockBlockMapper } from "./normalize.ts";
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
  if (version) return [s.java ? { kind: "skip", name: `java ${version} は未実行（作品の版 ${s.java.version} で記録する）` } : java];
  return [java, s.bedrockPending ? { kind: "skip", name: `bedrock 未実行（${s.bedrockPending}）` } : { kind: "bedrock" }];
}

let mapper: Promise<BedrockBlockMapper> | undefined;
/** 状態を持つブロックや有効パックのブロックも比べられるように、最小の対応にないブロックは Geyser の対応表で戻す */
const blockMapper = (): Promise<BedrockBlockMapper> => mapper ??= rewriteResources().then(({ mappingsJson }) => {
  const geyser = geyserBlockMapper(JSON.parse(readFileSync(mappingsJson, "utf8")) as MappingTables);
  return (type, states) => minimalBlockMapper(type, states) ?? geyser(type, states);
});

export async function checkBedrockGolden(s: Scenario, dir = scenariosDir): Promise<void> {
  const golden = readGolden(s, dir);
  if (!golden) throw new Error(`${s.id}: 正解データがない`);
  const fixed = (JSON.parse(readFileSync(join(repoRoot, "tools/servers.json"), "utf8")) as { java: { version: string } }).java.version;
  // 固定版のシナリオは比べない。Java の候補を試す canary では、固定版の版が記録とずれる（#1286）
  if (s.java && golden.java !== s.java.version) throw new Error(`${s.id}: 正解データは Java ${golden.java} の記録で、シナリオの版は ${s.java.version}。記録し直す`);
  const { state, log } = await (s.bedrockRuntime === "load-tick" ? runBedrockLoadTick(s, fixed)
    : s.bedrockRuntime === "actions" ? runBedrockRuntimeActions(s, fixed)
    : s.bedrockRuntime === "tick-end" ? runBedrockTickEnd(s, fixed) : runBedrock(s, await blockMapper()));
  if (s.play && !s.requiredObservations?.length) throw new Error(`${s.id}: 変換の受け入れ確認には requiredObservations が必要`);
  const result = assessComparison(s.java ? currentJavaBlocks(golden.state) : golden.state, state, s.requiredObservations, s.knownDiffs);
  const unexpected = unexpectedDiffs(result, s.knownDiffs);
  const stale = Object.keys(s.knownDiffs ?? {}).filter((p) => !result.diffs.some((d) => d.path === p));
  if (result.incomparable.length) console.log(`${s.id}: 比べられなかった値（ID 対応なし）\n  ${result.incomparable.join("\n  ")}`);
  console.log(`${s.id}: ${JSON.stringify({ required: result.required, knownDifferences: result.diffs.length - unexpected.length, incomparable: result.incomparable.length, completeMatch: result.completeMatch })}`);
  expect(result.passed, `必須観測の不足・比較不能・差分\n${JSON.stringify(result.checks)}\n${formatDiffs(unexpected)}`).toBe(true);
  expect(unexpected, `説明のない差分\n${formatDiffs(unexpected)}\n${log.join("\n")}`).toEqual([]);
  expect(stale, "knownDiffs にあるが、もう差分がない（消すこと）").toEqual([]);
}
