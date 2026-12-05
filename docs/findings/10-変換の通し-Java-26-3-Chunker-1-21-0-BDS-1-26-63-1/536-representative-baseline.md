# 代表マップ区画1〜4の BDS 基準（#536）

対象: Java 26.3、BDS 1.26.66.1、Chunker 1.21.0、Geyser revision `e9271c00413bc75d0df5b3c4f1d9ca9c9764d4c7`。

`ece17b1` の区画定義を `runRepresentativeMap` で単独実行し、初期ワールドを変換して全入力を実行した。区画の比較・入力・正規化は変更していない。観測は区画ごとに生成した `bedrock.json` の `comparison.passed` を用いた。

| 区画 | 全観測点 | 今回の一致 | 基準へ記録した安定した一致 |
| --- | ---: | ---: | ---: |
| blocks | 37 | 6 | 6 |
| progress | 28 | 1 | 1 |
| circuits | 56 | 33 | 31 |
| entities | 41 | 4 | 4 |

ID は `packages/bridge/src/representative-map/bedrock-baseline.json` の `matched` に記録した。blocks は各室の `bridge-retracted`、progress は `entrance`、circuits は入口と6室の initial / signal-wrong / empty / loaded / cleared、entities は入口と1室目の initial / early / reset。

circuits の bay-1-powered と bay-3-powered は今回カウンタ8で一致した。一方、ほかの powered は7または9で、Java の8と異なった。stopped は Java の9に対し16〜26だった。#406 の3回の記録でもこのカウンタが変動しているため、powered / stopped は基準に含めない。既存テストは、両版それぞれで増加・停止を検査する。

blocks の6つの clues は、看板と書見台の文字・本の内容が一致してもブロック状態が比較不能になった。`standing_sign` の `ground_sign_direction=4`、`lectern` の `cardinal_direction=west,powered_bit=false,direction=1` を Geyser の逆引きで一意に Java へ戻せない。受け持ちが明確でない6点は null とし、#536 に一覧を記録した。ほかの不一致には基準ファイルで受け持ち番号を記録した。

再現は `docs/representative-map.md` の「BDS の一致点の基準」の4区画実機テスト。基準からの退行、ID の欠落・重複・未登録は `bedrock-baseline.ts` が失敗にする。新しい一致 ID はログで通知する。

## 新規ワールドから3回の実機確認

実装コミット `3383382` の4区画の `*.servers.test.ts` を同じコマンドで3回実行し、毎回4テストが成功した。Java の正解 JSON とのバイト一致、既存の区画別 assertion、および基準42点を毎回確認した。再試行は使っていない。

| 区画 | 1回目の一致点数 | 2回目 | 3回目 | 毎回維持した基準 |
| --- | ---: | ---: | ---: | ---: |
| blocks | 6 | 6 | 6 | 6 |
| progress | 1 | 1 | 1 | 1 |
| circuits | 35 | 34 | 32 | 31 |
| entities | 4 | 4 | 4 | 4 |

circuits の基準外で一致した powered は1回目が bay-1 / 3 / 4 / 6、2回目が bay-1 / 3 / 6、3回目が bay-6 だった。新しい一致 ID のログ通知も確認した。基準の31点は3回とも同じ ID が一致した。

`npm run check` は80ファイル・547テスト成功。[手動の全実機 CI](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/46931075526) と [PR CI](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/46931785843) も成功した。手動 CI の4区画は再試行なし。別シナリオ `datapack/entity-nbt-write` の再試行成功は既存の #521 に記録した。

## 意図的な退行の検出

同じ4本の実機テストで、BDS を読み終えた直後・`assessComparison` に渡す前の状態だけを一時変更した。`run.ts` の BDS ドライバーの `read` をブロック形式にし、取得した `state` に対して次を挿入した。

```ts
if (["entrance", "1-bridge-retracted"].includes(checkpoint.id)) {
  state.scores!.repr_stage!.stage = -536;
}
```

区画単独実行では、下表の各1点だけに適用される。Java の記録と、他の BDS 観測点は変更していない。通常の比較が `scores.repr_stage.stage` の差分を生成し、基準検査によって4テストすべてが失敗した（Vitest 終了コード1、4 failed）。

| 区画 | 崩した基準 ID | 基準検査の失敗 |
| --- | --- | --- |
| blocks | 1-bridge-retracted | BDS 基準 blocks: 一致点が退行: 1-bridge-retracted |
| progress | entrance | BDS 基準 progress: 一致点が退行: entrance |
| circuits | entrance | BDS 基準 circuits: 一致点が退行: entrance |
| entities | entrance | BDS 基準 entities: 一致点が退行: entrance |

一時変更は終了時に復元し、`git diff --exit-code -- packages/bridge/src/representative-map/run.ts` で差分がないことを確認した。退行検証用の変更はコミットしていない。実機の3回確認と失敗検証の結果は PR #562 にも記録した。

## main 取り込み後の再採取（2026-12-05）

main `630cec9`（#508・#509 などのマージ後）を取り込んだ `610e055` で、4区画の実機テストを新規ワールドから3回実行した（`npx vitest run --config vitest.servers.config.ts packages/bridge/src/representative-map/{blocks,progress,circuits,entities}.servers.test.ts`）。3回とも4テスト成功、旧基準42点はすべて一致を維持した。

| 区画 | 1回目 | 2回目 | 3回目 | 3回とも新しく一致した ID |
| --- | ---: | ---: | ---: | --- |
| blocks | 18/37 | 18/37 | 18/37 | `N-before-button`・`N-wrong-lever`（N=1〜6、12点） |
| progress | 4/28 | 4/28 | 4/28 | `relay-1-initial`・`relay-1-wrong-1`・`relay-1-wrong-2` |
| circuits | 33/56 | 33/56 | 33/56 | なし（`bay-N-powered` の2点が実行ごとに入れ替わる。1・4、1・3、4・6） |
| entities | 4/41 | 4/41 | 4/41 | なし |

3回とも一致した15点を基準に加えた（blocks 18、progress 4、circuits 31、entities 4、計57点）。回路の `powered` は従来どおり基準に入れない。

不一致の観測点の差分を `runRepresentativeMap` の `comparison` で確認したところ、旧受け持ちの #19・#452・#459・#460・#470・#500・#509・#513 はすべて閉じていたが、点は一致していなかった。主な差分（同じ採取の `comparison.diffs`）と付け替え先は次のとおり。

| 区画・観測点 | 差分 | 付け替え先 |
| --- | --- | --- |
| blocks `1-clues` | 鉄扉 `3,-57,8`・`3,-56,8` が Java は `open=true`、BE は `open_bit:false`。看板（`waterlogged`）と書見台（`has_book`）が比較不能 | #695 |
| blocks `1-bridge` | 橋 `5,-58,7`〜`6,-58,9` が Java は waxed cut copper、BE は `air` | #691 |
| progress `relay-1-armed` | 目印 `61,-57,23` が Java は `gold_block`、BE は `air` | #692 |
| circuits `bay-2-signal-right` | 門 `38,-57,60`・`38,-56,60` が Java は `air`、BE は `iron_block` | #693 |
| entities `room-1-prepared` | Java は `minecraft:marker repr_marker_1`、BE は `je2be:marker repr_marker_1` | #694 |

この採取では circuits が bay-1 の後に進まず7/56点だったが、同じコミットの実機テスト3回は33/56点だった。この揺れの原因は調べていない。
