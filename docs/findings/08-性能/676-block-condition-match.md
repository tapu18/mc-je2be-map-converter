# #676 `execute if block` を BE のブロック照合で済ませる（BDS 実測）

計測日は2026-12-07。環境は #663（[663-entity-tick-cost.md](663-entity-tick-cost.md)）と同じ機械と版（Intel Core i5-11400、WSL2、BDS 1.26.66.1、安定版 Script API 2.11.0、JE 文法26.3）。各ラベルは独立した BDS プロセス3回で、watchdog・slow/spike 警告と Scripting ERROR は0件。

| ラベル | コード | 結果 |
| --- | --- | --- |
| 改善前 | `943cf2e` のプローブに、製品コード（`packages/core/src`・`packages/converter/src`）を main `dc98ddf` に戻したもの。結果の `revision` は `943cf2e` と記録される | [results-entity-676-before.json](../../../poc/function-tick-cost/results-entity-676-before.json) |
| 改善後 | `3c93316` | [results-entity-676-after.json](../../../poc/function-tick-cost/results-entity-676-after.json) |

再現は `node poc/function-tick-cost/record-entity.ts <ラベル> 3`。計時の境界は [計測手順](../../../poc/function-tick-cost/README.md) の「#663」。

## 変更

1. **変換時の振り分け**：`prepareBlockPredicates`（`packages/core/src/features/block/predicate.ts`）が、すべての `if|unless block` に `MappingLookup.runtimeBlockPredicate` の結果を `bedrockPredicate` として付ける。付いた条件はランタイムが `matchBlock`（`getBlock`＋`Block.matches`）で照合し、`readBlockCandidates` を呼ばない。付けるのは、逆引きの表で読むと一致・不一致が一意に決まる条件だけで、次は今の読み取り経路に残す。
   - 別の Java ブロックが同じ BE の状態になるもの（当時は `air`・`cave_air`・`void_air` → BE `air` も含んだ。#1223 で空気は `matchBlock` に移した）
   - 水没など BE の主層の状態で区別できないもの（`blockPredicate` が `inexact`）
   - 条件の BE の状態を表に書いていない行が、同じ BE ブロックの候補として並び得るもの
   - タグ、NBT 付き
   
   固定の Geyser 表（`servers/mappings/mappings.json`）で、Java ブロックごとの「状態なし」と「状態1つ」の条件8,713件のうち6,103件に付いた。付いた条件それぞれについて、同じ BE ID の表の全状態（計422,839件）で「読み取り経路の結果が曖昧にならず、`Block.matches` と同じ答えになる」ことを `packages/bridge/src/block-predicate.data.test.ts` で確かめている（表の状態を観測値とした照合で、表にない BE の状態は対象外）。
2. **読み取りの JS 側**：`readCandidates`（`packages/runtime-host/src/execution-host.ts`）で、逆引きの表を BE ID ごとに一度だけ配列へ直し（行ごとの分割代入と `Object.entries` をやめる）、`isWaterlogged` は Java 側の行が水没で分かれるブロックだけ読み、仮想 NBT（看板・インベントリの部品）は一致する行があるときだけ作る。

## 費用の変化

API の単価（µs/回、`je2be:entity-api`）。範囲は3回×その体数の3条件（一致数違い）の最小〜最大。`host.readBlockCandidates` は、各回の位置の計算に `entity.location` 2回（約3.5 µs、#663）を含む。他の `readBlock.*` と `host.matchBlock` は位置を先に計算してある。

| 呼出し | 体数 | 改善前 | 改善後 |
| --- | ---: | ---: | ---: |
| 製品 `readBlockCandidates()`（足元の石） | 50 | 31.6–37.9 | 26.5–30.3 |
| | 200 | 31.6–36.9 | 26.9–32.5 |
| | 800 | 30.4–34.2 | 26.1–30.4 |
| 製品 `matchBlock()`（石） | 50・200・800 | 15.1–20.9 | 14.9–20.4 |

読み取りの内訳（改善前の3回・全条件の範囲、µs/回。新しく `getBlock` したブロックに API を1段ずつ足す）。

| 段 | µs/回 |
| --- | ---: |
| `world.getDimension`＋`getBlock` | 11.1–15.4 |
| ＋`typeId`・`permutation.getAllStates()` | 15.1–20.1 |
| ＋`isWaterlogged` | 15.2–19.2 |
| ＋`getComponent("minecraft:sign")`・`("minecraft:inventory")` | 16.9–22.0 |
| `attempt` と位置の配列の写し（JS のみ） | 0.9–1.3 |
| 石の1行の照合（分割代入と `Object.entries`、JS のみ） | 1.0–1.8 |

- 改善前の読み取り（約31〜38 µs、`location` 約3.5 µsを含む）のうち、BE API は約17〜22 µs。残り約10 µsが JS 側で、改善後は約5 µsに減った（推定：位置の計算分を引いた差）。
- `matchBlock` の約15〜21 µsはほぼ `getBlock`（約12 µs）と `getDimension`・`matches` で、読み取りの BE API の部分と同程度の下限。

tick の差分（`je2be:entity-tick`、全一致。`if block` を足した `block` 変種と `at` 変種の tick 全体の差を、選ばれた1体×1行で割った値。µs、3回）。

| 体数 | 改善前 | 改善後 |
| ---: | --- | --- |
| 50 | 48.4・49.2・50.0 | 32.0・43.2・44.4 |
| 200 | 50.9・46.1・54.5 | 28.2・34.5・28.2 |
| 800 | 40.2・41.9・41.5 | 29.3・27.6・31.2 |

- `block` 変種の照合の計時は、改善前は `readBlockCandidates` に1体×1行あたり30.3〜39.2 µs、改善後は `matchBlock` に19.8〜30.4 µs（計時ラッパー込み）で、改善後の `readBlockCandidates` の呼出しは0回。
- `if block` 1回の費用は、200・800体で約45 µs → 約30 µs（約15 µs、3〜4割減）。50体はサンプルが少なく揺れが大きい。
- #583 の行（score 変種）800体・全一致の tick 全体は 916〜965 → 799〜823 ms/tick、200体は240〜244 → 198〜214 ms/tick（各回の平均）。

## 計測上の制約

- `Date.now()` の分解能は1 ms。tick の差分は変種の間で他の費用が同じだという前提の推定。
- 改善後の `readBlockCandidates` の単価は、石（表の1行、NBT なし）だけを測った。表の行が多いブロック（階段など）での変化は測っていない。
- `Block.matches` の結果は表の状態を観測値とみなした照合で確かめた。BDS が表にない BE の状態を返す場合、読み取り経路は「対応がない」の失敗、`matchBlock` は false になり、`unless` の結果が変わり得る（未確認）。
