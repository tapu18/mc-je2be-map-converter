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
