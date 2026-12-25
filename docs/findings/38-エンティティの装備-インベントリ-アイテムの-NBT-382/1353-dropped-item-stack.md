# 落下アイテムの中身の書き換え（#1353）

Java 26.3、BDS 1.26.71.1 で 2026-12-24 に測った。

- **シナリオ**：[`datapack/dropped-item-write`](../../../scenarios/datapack/dropped-item-write.json) と [Java の記録](../../../scenarios/datapack/dropped-item-write.java.json)。BE の結果は 3 回とも一致した
- **BDS の試験**：[dropped-item-write.servers.test.ts](../../../packages/runtime-host/src/dropped-item-write.servers.test.ts)。シナリオで読めない名前・説明・エンチャント・火・再起動後の順序を確かめる

## Java の動き

| 操作 | 結果 |
| --- | --- |
| `data modify entity … Item set from entity <額縁> Item` | 1 を返す。続けて同じ値を書くと失敗する |
| `item replace entity … contents with …` | 1 を返す。同じ内容をもう一度書いても成功する |
| `container.0` | `contents` と同じスロットを指す |
| `item replace … contents with air` | 成功し、5 tick 後には個体がない |
| `Item set value {}`、`Item.id` に `minecraft:air` | 成功し、個体が消える |
| `Item.count set value 0` | 成功し、1 個のアイテムとして残る |
| `Item.id` だけの変更 | 損傷値と `custom_data` が残る |
| 書き換えの後 | UUID・タグ・スコア・`PickupDelay`・`Age`・位置・速度と、`@e` での並び順は変わらない |

## BE での再現

[BE の `itemStack` は書き換えられない](01-エンティティの装備-インベントリ-アイテムの-NBT-382.md)ので、同じ位置に新しい個体を出し、元の個体を消す。

- 位置・速度・向き・名前・タグ・動的プロパティ（UUID・所有者・`PickupDelay` など）・スコア・火・浮遊・`Age` を移す。`Age` の寿命で個体を出し直す処理（[#970](../37-名前-タグ-火-接地とフラグの仮想-NBT-381/970-entity-age.md)）と同じ関数を使う。
- 実行中のコマンドが持つ古い ID は新しい ID に読み替える（[#1350](../04-Script-API/1350-painting-variant-executor.md) の仕組みを `replaced-entities.ts` に分けて共用する）。書いた行の後の `@s` も同じアイテムを指す。
- 並び順は、最初の個体の ID を動的プロパティに残して保つ。再起動の後も変わらない。`variant` を書いた絵画と、`Age` のために出し直したアイテムも同じ扱いになる。
- 中身を写す元が額縁や別の個体なら、BE のスタックごと写す。NBT で読めない名前・説明・エンチャントも移る。

## 差

- BE が落としたアイテムに付ける拾得遅延は、置き換えるたびに最初からになる。
- 乗せている・乗っているエンティティとの関係は移らない。
- ランタイムが数え始める前からあったアイテムは、経過時間がわからないまま BE の寿命が最初からになる。
- 名前・説明・エンチャントは storage へ写すと落ちる。storage を通して書き戻すと戻らない。
- エンチャントなど、ランタイムが元の値を読めないコンポーネントは、まるごと書くことだけできる。一部の変更と削除は変換時に要対応にする。
- `Item.components` 全体は、命令に直接書いた値だけを受け付ける。
- 額縁への書き込みは [#1417](../04-Script-API/1417-write-frame-items.md) で対応した。

書き換える行には `DP_DROPPED_ITEM_REPLACED`（注意）を出す。チェーンは `CHAIN_` で始まる同名のコードになる。

## 測っていないこと

- プレイヤーのすぐ近くで書き換えたとき、拾えるまでに Java より何 tick 長くかかるか
