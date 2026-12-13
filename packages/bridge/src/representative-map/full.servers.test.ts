// #420 の通し照合（#733）：全 7 区画を 1 ワールドに入れて変換し、BDS で順に進める。
// 区画どうしの段階スコアの引き継ぎ、tick 関数の合算、共有スコア・エンティティの干渉を区画単独の試験では見ないため、ここで見る。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { extractWorld } from "@je2be/converter";
import { representativeMap } from "./click-ui.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";
import { runRepresentativeMap } from "./run.ts";

/**
 * 変換レポートで想定する警告コードの件数。変わったら、新しい警告が BDS の照合結果と合うか確かめてから更新する。
 * 件数の増減は変換器の変更で起きうるため、コードの集合と件数の両方で知らせる。
 */
const expectedCodes: Record<string, number> = {
  CHAIN_REPEAT_CHUNK_ORDER: 3,
  CHAIN_RUNTIME_DEFERRED: 37,
  CHAIN_RUNTIME_DEFERRED_NBT: 28,
  CHAIN_RUNTIME_DEFERRED_SHARED: 34, // 区画6の空腹ボタン（#806）を含む
  CHAIN_RUNTIME_DEFERRED_SUCCESS: 12,
  CMD_NOT_NATIVE: 135,
  DP_ADVANCEMENT_TRIGGER_APPROXIMATED: 1,
  DP_REWRITE_CHANGED: 21, // 区画4の関数の limit=1（7 行 × 3 部屋。#835）。部屋ごとのタグで選び、BDS の照合は全点一致
  DP_SUMMON_NBT: 6,
  ENTITY_DISPLAY_APPEARANCE: 3, // 区画の text_display（#640 で再配置するようになった）
  ENTITY_FIELD: 5,
  SCORE_TRIGGER_INPUT: 2,
};
/**
 * 想定する hazard。チャンクをまたぐ独立したリピートどうしが同じスコアを読み書きする 3 か所（区画4の鍵台と出口、区画5の部屋1）。
 * どれも段階スコアと部屋のスコアで順を決めており、BDS の照合で一致する。
 */
const expectedHazards: Record<string, number> = { repeat_chunk_state: 3 };

test("runs all seven sections in one converted world against the BDS baseline and the conversion report", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "je2be-representative-full-"));
  try {
    const result = await runRepresentativeMap(representativeMap, join(temporary, "full"));
    // #793: setup must not break blocks into dropped items in the initial world.
    expect(extractWorld(join(temporary, "full", "java-world")).entities.filter(({ nbt }) => nbt.id === "minecraft:item")).toEqual([]);
    expect(result.sections.map(s => s.id)).toEqual(representativeMap.sections.map(s => s.id));
    const report = result.report!;
    console.log(`full: report ${JSON.stringify({ status: report.status, warnings: report.warnings, codes: report.codes, hazards: report.hazards })}`);
    for (const section of result.sections) {
      if (!("checkpoints" in section)) throw Error(JSON.stringify(section));
      console.log(`full: ${section.id} ${section.status} tickCost ${JSON.stringify(section.tickCost)}`);
    }
    // Check every section before failing so one run reports all regressions.
    const errors = result.sections.flatMap(section => {
      try { if ("checkpoints" in section) assertBedrockBaseline(section); return []; }
      catch (error) { return [String(error)]; }
    });
    expect(errors).toEqual([]);
    expect(report.unclassified).toEqual([]);
    expect(report.codes).toEqual(expectedCodes);
    const hazards: Record<string, number> = {};
    for (const { kind } of report.hazards) hazards[kind] = (hazards[kind] ?? 0) + 1;
    expect(hazards).toEqual(expectedHazards);
    console.log(`full: ${result.elapsedMs} ms`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 1_200_000);
