# 変換レポートの分類できない警告の件数（#1301）

2026-12-24、main `f3cd0679` に #1301 の変更を載せた変換器で、`sample-map/` の配布 ZIP 20 本を `convert` CLI で変換し、`<出力>.report.json` の `warnings` のうち `code` が `UNCLASSIFIED` のものを数えた（Chunker 1.21.0、`setup:grammars` で導入した JE 1.20.4〜26.3 の文法。BE の起動はしていない）。

| 作品 | 変換 | 警告 | `UNCLASSIFIED` |
| --- | --- | ---: | ---: |
| map-01 | ok | 1,093 | 0 |
| map-02 | ok | 598 | 0 |
| map-03 | ok | 703 | 0 |
| map-04 | ok | 1,772 | 0 |
| map-05 | ok | 1,116 | 0 |
| map-06 | ok | 408 | 0 |
| map-07 | ok | 446 | 0 |
| map-08 | ok | 574 | 0 |
| map-09 | ok | 1,811 | 0 |
| map-10 | ワールドなし | — | — |
| map-11 | ok | 6,550 | 0（途中の計測では 1） |
| map-12 | ok | 1,082 | 0 |
| map-13 | ok | 11,273 | 0 |
| map-14 | ok | 348 | 0 |
| map-15 | ok | 123 | 0 |
| map-16 | ok | 312 | 0 |
| map-17 | ok | 1,576 | 0 |
| map-18 | 対象外の版（DataVersion 3465） | — | — |
| map-19 | ok | 58,756 | 0 |
| map-20 | ok | 282 | 0 |

- 変換できた 18 ワールドで 0 件。残る 2 本は変換レポートがなく、数えていない。
- mannequin の理由は、map-01 で `ENTITY_MANNEQUIN_ATTRIBUTE` 3 件・`ENTITY_MANNEQUIN_SKIN` 3 件、map-11 で 2 件・1 件に分類された。#1301 の前は、map-01 の 6 件が `UNCLASSIFIED` だった。
- mannequin の規則を足した時点（`52018aa9`）で全部を変換すると、map-11 に 1 件残った。`summon` の `Tags` に空または長すぎるタグがあり、召喚の NBT を読み取れない理由だった。`CMD_SUMMON_INVALID` の規則を足し、map-11 だけを変換し直して 0 件になった。ほかの作品の数は `52018aa9` のもの（後の変更は規則の追加だけ）。

配布物は公開しないため、CI では再現しない。理由の一覧と規則の対応は `packages/converter/src/convert-report.test.ts` の「mannequin と装備の理由（#1301）」で確かめる。
