# #677 スコア投影の偽プレイヤー照合を objective ごとに1度にする（BDS 実測）

計測日は2026-12-05。環境は #663（[663-entity-tick-cost.md](663-entity-tick-cost.md)）と同じ（Intel Core i5-11400、WSL2、BDS 1.26.66.1、安定版 Script API 2.11.0、JE 文法26.3、Node v24.13.1、#573 適用前の確定処理）。各ラベルは独立した BDS プロセス3回で、警告・watchdog は0件。

| ラベル | コード | 結果 |
| --- | --- | --- |
| 改善前 | `ea8ef8b`（main `0d1f627` にプローブの `objective.getScores` だけを足したもの） | [results-entity-677-before.json](../../../poc/function-tick-cost/results-entity-677-before.json) |
| 改善後 | `1a95d52` | [results-entity-677-after.json](../../../poc/function-tick-cost/results-entity-677-after.json) |

再現は `node poc/function-tick-cost/record-entity.ts <ラベル> 3`。計時の境界は [計測手順](../../../poc/function-tick-cost/README.md) の「#663」。

## 変更

`projectHolder`（`packages/runtime-host/src/holders.ts`）は、エンティティ（プレイヤーを含む）の保持者に書くたびに `objective.getParticipants()` の全参加者を走査し、同名の偽プレイヤーを消していた。改善後は `FakePlayers` が objective の偽プレイヤーを名前で引ける表にし、1回の投影（`project`、起動時の `projectAllScores`、同期での参加・退出の投影）の中で objective ごとに1度だけ読む。表を読んだ後に同じ投影の中で偽プレイヤーとして書いた名前は、同名の実体へ書くときに読み直す。

照合するのは、`holderTarget` が偽プレイヤーへ向けうる名前（数字列でない名前と、32 ビット整数の範囲の数字列）の保持者だけにした。範囲外の数字列は偽プレイヤーにしないため（`holderTarget`）、ランタイムが同名の偽プレイヤーを作ることはない。

## エンティティ ID の範囲

改善後の記録では、3回×9条件で生成した防具立て各50・200・800体（計4,050体）の `Entity.id` は、すべて `-8589934591` 〜 `-8589931434` で、32 ビットの範囲に入るものは0体だった（結果 JSON の `api[].semantics.int32Ids` と `idRange`）。#331 の試験プレイヤーと防具立ても範囲外だった（[記録](../27-地形とコマンドのブロック状態の対応差-111/12-エンティティとプレイヤーのスコア保持者-331.md)）。この範囲では、偽プレイヤーの照合が必要なのはプレイヤー名の保持者に限られ、エンティティだけが変わる投影は参加者を読まない。

## 費用の変化

API の単価（µs/回、`je2be:entity-api`）。範囲は3回×その体数の3条件（一致数違い）の最小〜最大。`projectHolder` の単体測定は呼出しごとに表を作り直すが、防具立ての ID は照合しないため参加者を読まない。

| 呼出し | 体数 | 改善前 | 改善後 |
| --- | ---: | ---: | ---: |
| 製品 `projectHolder()`（1保持者） | 50 | 29.1–34.4 | 6.8–8.3 |
| | 200 | 97.2–111 | 7.1–8.6 |
| | 800 | 369–409 | 7.0–8.8 |

全数のスコアが変わる tick の投影（`je2be:entity-tick` の `projectMs`、全一致の self・score 変種の平均）。

| 体数 | 改善前 ms/tick | 改善前 µs/保持者 | 改善後 ms/tick | 改善後 µs/保持者 |
| ---: | ---: | ---: | ---: | ---: |
| 50 | 2.0–2.6 | 40–52 | 0.6–1.0 | 12–20 |
| 200 | 21.4–26.2 | 107–131 | 2.0–2.4 | 10–12 |
| 800 | 309–340 | 387–425 | 8.0–11.7 | 10–15 |

- 改善後の投影は1保持者あたり約10〜15 µsで体数によらず、体数に比例する。50体の値は1 ms の分解能で粗い。
- 800体・全一致の tick 全体は、self 変種で659〜730 → 334〜393 ms、score 変種で1261〜1369 → 863〜1034 ms（各回の平均の範囲）。

## readScores

`readScores` は objective ごとに `getParticipants()` を1回呼び、参加者ごとに `getEntity()`・`isValid`・`typeId`・`id`・`getScore()` を読む。走査はすでに1回で、費用は参加者数に比例する（800体で1回3.5〜5.4 ms、改善前後で同程度）。`getScore` の代わりに一括の `objective.getScores()` を使う案は、1件あたり50・200・800体で3.0〜3.6・3.0〜5.4・2.8〜3.6 µs（改善前後の6回）で、`getParticipants()`（800体で1件0.1〜0.2 µs）と `getScore(entity)`（約2 µs）の和より高く、採らなかった。
