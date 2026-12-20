# 飾り壺の `item` の読み出し（#1033）

Java 26.3 と BDS 1.26.70.3 で、飾り壺の中身を `data`・`execute` から読んだ結果を比べた。読み方そのものの実測は [#1006](1006-pot-lock-loot-table.md)。

根拠は [datapack/decorated-pot](../../../scenarios/datapack/decorated-pot.json)。Java で記録し、BDS と3回照合して、3回とも完全に一致した。

## Java の規則

| 操作 | 結果 |
| --- | --- |
| 空の壺への `if data block … item` | 成立しない。`unless` は成立する |
| 中身のある壺の `item` | `id`・`count`・`components` の compound。`Slot` はない |
| 容器の `Items` に壺の `item` を `append` | 成功し、スロット 0 に入る |
| 壺を壊して `air` にした後の `unless data block … item` | 行が失敗し、成立しない |

## BE の読み出し

- 空・1個・64個・損傷した剣・`item_name` 付きの鉄インゴット（3個と1個）で、`data get`、`if|unless data block`、`data modify storage … from block`、`if|unless block decorated_pot{item:…}` が Java と一致した。
- 対象のマップと同じ形 `execute as @e[tag=…] at @s if data block ~ ~ ~ item.components{"minecraft:item_name":"…"}` は、正しい名前の壺だけで成立した。
- 壺の中身は、Java のワールドから変換した壺（Chunker 経由）と、BE でホッパーから入れた壺の両方で読めた。
- 読んだ後のアイテムエンティティは 0 個で、y=312〜319 と y=-52〜-45 に飾り壺はなかった（このワールドでの複製先は y=318。`decorated-pot.ts` の選び方による）。2 tick 後に読み直しても同じ値だった。
- 読んだ後に壺を `setblock … air destroy` で壊すと、鉄インゴット 3 個が名前ごと落ちた。元の壺の中身は変わっていない。
- 同じ tick の中で壺を `clone`・`setblock` で置き換えると、次の読み出しは新しい壺の中身になる。

## 見つかった差

中身のある壺を `setblock … air`、`setblock … stone`、`fill … air` で置き換えると、Java では何も落ちず、BDS では中身が落ちる。チェストの `setblock … air` は、どちらも落ちない。壺を一度も読まない状態で1回測った。直す作業は [#1167](https://github.com/tapu18/silkport/issues/1167)。
