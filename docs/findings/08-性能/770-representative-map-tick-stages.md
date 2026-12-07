# 代表マップ全 7 区画のランタイムの runTick の段階別内訳と改善（#770）

2026-12-07、BDS 1.26.66.1、`@minecraft/server` 2.11.0。#733（`733-representative-map-tick-cost.md`）で、全 7 区画を 1 ワールドに変換すると `runTick` が手元 43–47 ms/tick、CI 52–56 ms/tick かかり、50 ms の tick 予算を超えることがわかった。その内訳を測り、支配的な費用を除いた。

## 方法

- 環境と対象は #733 と同じ（手元：i5-11400、WSL2。CI：GitHub Actions の `servers / bridge-1`）。`full.servers.test.ts` で全 7 区画の 1 ワールドを BDS で順に進める。
- 段階計時：`addRuntimeProbe` が probe 用に複製したバンドルで、`RuntimeSession` の `recordScoreTick`・`syncScores`・`runQueuedChains`・`execute`・`executeNativeNow`・`executeWritable` を包み、`runTick` の中の呼び出しだけを呼び出し経路（例：`runQueuedChains>execute>syncScores`）ごとに `Date.now()` で計る（内側を含む時間と回数）。区画ごとに tick あたりの平均にして `tickCost.stages` に出す。製品のバンドルは変えない。
- `executeWritable` の中の内訳（スナップショット・射影・コマンド本体）と、`syncScores` の読み直しを無効にした操作は、手元で一時的に計時・計数を足したバンドルで 1 回ずつ測った（コミットしていない）。

## 修正前の内訳（手元 1 回、`10d1ba5`）

単位は ms/tick。全 7 区画で同じ傾向で、範囲は区画の間の最小–最大。

| 段階 | ms/tick | 回数/tick |
| --- | ---: | ---: |
| `runTick` 全体 | 44.99–49.45 | 1 |
| `runQueuedChains`（遅延したチェーン） | 42.50–46.74 | 1 |
| └ チェーンのブロックの `execute` | 41.34–45.31 | 32.84–33.16 |
| 　├ `syncScores` | 24.24–26.31 | 同上 |
| 　└ `executeWritable` | 16.85–19.40 | 同上 |
| tick 関数・進捗の `execute` | 1.43–2.13 | 1 |
| 先頭の `syncScores` | 0.84–0.98 | 1 |

- 費用のほぼすべてが、常時実行のリピートから毎 tick 遅延される約 33 個のチェーンのブロックの実行だった。区画を操作しているかによらず、待機中の区画のチェーンも毎 tick 動く。
- `syncScores` は、管理する全 objective（全 7 区画で 19 個）について BE のスコアを読み直す。ブロックごとに 1 回、約 0.75 ms かかっていた。
- `executeWritable` の内訳（一時計時、`syncScores` の修正後の 1 回）：コマンド本体 9.8–14.1 ms（約 34 回）、スナップショット 6.1–7.0 ms（約 92 回）、射影 5.1–6.0 ms（約 58 回）。ブロックの数より多いスナップショットと射影は、ネイティブのブロック条件（`execute if block …`）の前に毎回スコアを射影していたため。
- `syncScores` を省く修正の後も、読み直しを無効にした操作の 9 割以上（18–22 回/tick）は、変換器がネイティブのブロック条件に付ける `… run gamerule commandblockoutput`（値なしの問い合わせ）だった。

区画単独の合計（25.19 ms、#733）より連結した 1 ワールドが大きくなる理由：1 回の `syncScores` が全区画の objective を読むため、費用が「遅延チェーンのブロック数 × objective 数」で増える。全区画をつなぐとブロック数と objective 数の両方が増える。修正後は全 7 区画のワールドでも約 10 ms で、区画単独の合計より小さい。

## 修正

1. tick の中（`runTick` の間）は BE がセッションを通してしか変わらない。書き込み可能な `syncScores` が BE を一度読んだら、BE のスコアを変えうる操作があるまで読み直さない。読み直しに戻す操作は、score-blind でないネイティブ委譲（ブロックの書き込み・音・パーティクル・メッセージ・タグ・gamerule の問い合わせ・`run` のない `execute` 条件以外。`store` を含むものは常に戻す）と、読み取りとブロックの書き込み以外のホスト操作（召喚、削除、アイテム、エンティティの書き込みなど）。tick の外（イベント、ランチャーのコールバック）は従来どおり毎回読む。
2. ネイティブのブロック条件の前の射影を省く。ブロックしか読まないため、#648 の score-blind な終端と同じ扱い。
3. `Scoreboard` に変更の回数（`revision`）を持たせ、`executeWritable` はコマンドの前後で変わっていなければスナップショットと射影を省く。

## 修正後（`ff6ee60` 以降）

### 手元（3 回、すべて成功）

平均・p95・最大・開始間隔は 3 回の範囲。

| 区画 | tick 数 | `runTick` 平均 | `runTick` p95 | `runTick` 最大 | `commitState` 平均 | 開始間隔の平均 | 開始間隔の p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 ブロック | 991–998 | 10.77–10.92 | 13–14 | 18–21 | 1.95–1.97 | 50.00–50.01 | 54 |
| 2 進行管理 | 861–908 | 9.78–9.97 | 12 | 17–23 | 1.98–2.02 | 49.97–50.01 | 54 |
| 3 回路 | 1,212–1,223 | 11.28–11.58 | 14 | 21–31 | 2.00–2.03 | 50.00 | 54 |
| 4 エンティティ | 616–633 | 10.07–10.14 | 12–13 | 18–23 | 2.02–2.05 | 50.00 | 53–54 |
| 5 プレイヤー | 648–688 | 10.14–10.25 | 12–13 | 24–25 | 2.02–2.05 | 50.00–50.01 | 54 |
| 6 進捗 | 530–562 | 10.40–10.60 | 13 | 19–28 | 2.06–2.09 | 50.00 | 53–54 |
| 7 クリックUI | 120–152 | 10.11–10.18 | 12 | 17–22 | 2.08–2.17 | 49.99–50.01 | 53–54 |

修正後の内訳（手元 1 回）：`runQueuedChains` 7.82–9.36 ms のうち `executeWritable` 6.89–8.38 ms、チェーンの中の `syncScores` は 33 回で 0.02–0.06 ms。先頭の `syncScores` 1.10–1.19 ms。

### CI（[run 47842367392](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/47842367392/job/146709186229)、head `ff6ee60`）

| 区画 | tick 数 | `runTick` 平均 | `runTick` p95 | `runTick` 最大 | `commitState` 平均 | 開始間隔の平均 | 開始間隔の p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 ブロック | 925 | 10.73 | 12 | 17 | 2.13 | 50.00 | 51 |
| 2 進行管理 | 847 | 9.22 | 10 | 14 | 1.98 | 49.98 | 50 |
| 3 回路 | 1,170 | 10.62 | 12 | 19 | 1.99 | 50.00 | 51 |
| 4 エンティティ | 600 | 9.54 | 11 | 14 | 2.00 | 50.00 | 50 |
| 5 プレイヤー | 634 | 9.90 | 11 | 18 | 2.04 | 50.00 | 50 |
| 6 進捗 | 523 | 10.03 | 11 | 17 | 2.02 | 50.00 | 50 |
| 7 クリックUI | 112 | 9.54 | 10 | 12 | 2.07 | 50.00 | 50 |

CI の `runTick` 平均は 52–56 ms から 9.2–10.7 ms になり、tick の開始間隔は平均 50 ms に戻った。全観測点は手元・CI とも一致した。

## 根拠

- `packages/bridge/src/representative-map/full.servers.test.ts` の出力（`full: <区画> 一致 tickCost …`、`stages` を含む）。修正前は手元 1 回、修正後は手元 3 回と CI の run 47842367392。
- 計測コードは `packages/bridge/src/runtime-probe.ts`（`addRuntimeProbe` の段階計時）と `packages/bridge/src/representative-map/run.ts`（`summarizeTickCost` の `stages`）。
- 修正は `packages/runtime-host/src/session.ts`（`beginTick`・`endTick`・`scoreBlindNative`・`executeWritable`）、`packages/runtime-host/src/loop.ts`、`packages/core/src/runtime/scores.ts`（`revision`）。単体テストは `host.test.ts` と `scores.test.ts`。
- 残る費用の大半は遅延チェーンのコマンド本体（約 33 回/tick）で、区画を操作していないときも毎 tick 動く。
