# 容器への `LootTable` の設定と、その場での展開（#1032）

Java 26.3（Fabric Carpet）と BDS 1.26.70.3、`@minecraft/server` 2.11.0 で 2026-12-19 に測った。いつ展開されるかなどの基本の規則は [#1006 の記録](1006-pot-lock-loot-table.md#loottable)にある。

根拠の欄の意味は次のとおり。

- **Java**：[java.servers.test.ts](../../../poc/container-loot-table/java.servers.test.ts) と[結果](../../../poc/container-loot-table/results.java.json)
- **シナリオ**：[container-loot-table.json](../../../scenarios/datapack/container-loot-table.json)。Java の記録と変換後の BDS を比べる

## `data modify … LootTable set value` の結果

| 対象・値 | Java の結果 | 根拠 |
| --- | --- | --- |
| チェスト、トラップチェスト、銅のチェスト、樽、ホッパー、ディスペンサー、ドロッパー、シュルカーボックス、クラフター | 成功してキーが残る。開けないまま同じ値を書くと失敗する | Java |
| かまど、醸造台、ジュークボックス、彫刻された本棚、エンダーチェスト | 成功するが、キーは残らない。何度でも成功する | Java（かまどと醸造台はシナリオも） |
| 石 | 失敗する | Java、シナリオ |
| 存在しない表、空文字列、名前空間のない名前 | 成功し、元の中身が消える | Java |
| ID にできない文字列、数、compound | 成功するが、元の中身は残る | Java |

## 展開

| 項目 | Java の結果 | 根拠 |
| --- | --- | --- |
| 種類ごとの合計 | プレイヤーが右クリックで開けたとき、表の合計どおり。`if items block` で展開したときも同じ合計になる | Java |
| スタックの分け方 | 空きスロットがある間、スタックを乱数で分ける。石 64 個は、樽では 2〜25 スロット、ホッパーでは 2〜5 スロットに分かれた（各 60 回の観測範囲） | Java（分かれることだけを結果に固定。範囲は実行時の表示） |
| スロットより多いスタック | あふれた分は消える。鉄の剣 30 本は、樽で 27 本、ホッパーで 5 本になる | Java、シナリオ |
| 個数 0 のスタック | 入らない | Java、シナリオ |
| 条件の位置 | ブロックの中心 | Java、シナリオ |
| 条件の `this` | 開けたプレイヤー。`if items block` で展開したときはいない | Java |

## BE での再現

行を実行した時に表を評価し、容器を空にしてから、同じ分け方でスロットへ入れる。シナリオの容器 8 種で、元の中身が消えること、種類ごとの合計、あふれ、成否と結果値が Java と一致した。マクロの行と、`map-03` と同じ `execute as … at @s run data modify block ~ ~ ~ …` の形も含む。

Java との差は[互換性の一覧](../../compatibility/commands.md#容器の-loottable)にまとめた。

## 測っていないこと

- つながった大きいチェスト（[#956](https://github.com/tapu18/mc-je2be-map-converter/issues/956)）
- `LootTableSeed` を指定した中身
- 変換後の BDS のクラフター

## 実際のマップ

`map-03`（Java 1.21.11）を変換すると、変換レポートの `LootTable` の未対応は 5 行から 0 行になり、ほかの診断は増えなかった（手元）。使われる 5 つの表は、どれも変換後の評価器で中身を作れた（手元。BDS の中でこのマップの関数は動かしていない）。
