// #420 の通し照合（#733）：全 9 区画を 1 ワールドに入れて変換し、BDS で順に進める。
// 区画どうしの段階スコアの引き継ぎ、tick 関数の合算、共有スコア・エンティティの干渉を区画単独の試験では見ないため、ここで見る。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { extractWorld } from "@je2be/converter";
import { representativeMap } from "./reward-room.ts";
import type { NormalizedState } from "../scenario/types.ts";
import { assertRoomRecording } from "./room-recording.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";
import { runRepresentativeMap } from "./run.ts";

/**
 * 変換レポートで想定する警告コードの件数。変わったら、新しい警告が BDS の照合結果と合うか確かめてから更新する。
 * 件数の増減は変換器の変更で起きうるため、コードの集合と件数の両方で知らせる。
 */
const expectedCodes: Record<string, number> = {
  CHAIN_REPEAT_BLOCK_ORDER: 6, // 区画3の各室。下の expectedHazards
  CHAIN_REPEAT_CHUNK_ORDER: 3,
  CHAIN_RUNTIME_DEFERRED: 29,
  CHAIN_RUNTIME_DEFERRED_NBT: 30,
  CHAIN_RUNTIME_DEFERRED_SHARED: 32, // 区画6の空腹ボタン（#806）と区画9のルール変更を含む
  CHAIN_RUNTIME_DEFERRED_SUCCESS: 12,
  CHAIN_RUNTIME_DEFERRED_TRIGGER: 12, // 区画4と5の give・clear が inventory_changed の進捗を達成し得る（#1239）。以前は別の理由で後に回していた
  CMD_NOT_NATIVE: 138,
  DP_ADVANCEMENT_TRIGGER_APPROXIMATED: 2,
  DP_REWRITE_CHANGED: 21, // 区画4の関数の limit=1（7 行 × 3 部屋。#835）。部屋ごとのタグで選び、BDS の照合は全点一致
  DP_SUMMON_NBT: 7, // 区画9の鶏の NoAI は止める種類なので警告しない（#1295）
  ENTITY_DISPLAY_APPEARANCE: 4, // 区画4と8の text_display
  ENTITY_FIELD: 6,
  SCORE_TRIGGER_INPUT: 2,
};
/**
 * 想定する hazard。チャンクをまたぐ独立したリピートどうしが同じスコアを読み書きする 3 か所（区画4の鍵台と出口、区画5の部屋1）。
 * どれも段階スコアと部屋のスコアで順を決めており、BDS の照合で一致する。
 * 同じチャンクの 6 か所は、区画3の各室の常時実行のリピートと、レッドストーンで動くリピート（Java の順が保存されない。#1241）。
 */
const expectedHazards: Record<string, number> = { repeat_block_state: 6, repeat_chunk_state: 3 };

test("runs all nine sections in one converted world against the BDS baseline and the conversion report", async () => {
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
    const recordings = JSON.parse(readFileSync(join(temporary, "full", "java.json"), "utf8")) as
      { id: string; checkpoints: { id: string; state: NormalizedState }[] }[];
    for (const recording of recordings.slice(-2)) assertRoomRecording(recording);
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
