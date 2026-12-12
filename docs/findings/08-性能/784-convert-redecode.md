# 変換時のデータパックの再解析を減らす（#784）

2026-12-13、開発機（WSL2、Node）で配布マップ 19 ワールドを `convertWorld` に通した。地形変換は含まない（Chunker の起動を、`level.dat` だけを置くスクリプトに置き換えた）。文法がない 2 ワールドは除き、17 ワールドを比べた。時間は CPU プロファイルを取りながらの各 1 回で、揺れは測っていない。

## 出力は変わらない

17 ワールドすべてで、`interaction.json`・`manifest.json`（UUID）・`datapacks.js`・`storage.js`・`data.js`・trigger の目的変数・変換レポートのハッシュが変更前と一致した。

## 最大の作品（`datapacks.js` 212 MB）の時間

| 処理 | 変更前 | 変更後 |
| --- | --- | --- |
| `convertWorld` 全体（地形変換を除く） | 34.8 秒 | 25.4 秒 |
| `interactionDefinition` | 5,836 ms | 68 ms |
| `stableUuid` の合計 | 1,572 ms | 741 ms |
| `collectDisplayModels`（変えていない） | 5,053 ms | 4,915 ms |
| `decodeAll`（変えていない） | 4,940 ms | 4,933 ms |

1 行目は実行時間、ほかはプロファイルの包括時間。`interactionDefinition` は、命令に必要な語（`summon` と `interaction`、または `data`・`entity` と `width`/`height`）がない行を復元しない（`packages/converter/src/serialized-commands.ts`）。

## 標準出力

同じ作品の `datapacks` の診断は 57,626 件で、`datapacks` の報告は JSON で 38.7 MB だった。標準出力には理由ごとの件数だけを出し、全件は `.report.json` に残す。

根拠のテスト：`interaction-pack.test.ts`、`convert.test.ts`、`convert-report.test.ts`、`convert-output.test.ts`。
