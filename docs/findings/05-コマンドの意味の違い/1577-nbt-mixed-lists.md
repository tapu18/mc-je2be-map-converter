## ブロック・アイテム・marker の NBT の、型の混ざったリスト（#1577）

Java 1.21.4・1.21.5・26.3 で、チェストの中のアイテムと落下アイテムの `custom_data`、marker の `data` のリストに、型の違う値を入れた（2026-12-26）。記録はシナリオ [`datapack/nbt-mixed-lists`](../../../scenarios/datapack/nbt-mixed-lists.json)（`.java.1.21.4.json`、`.java.1.21.5.json`、`.java.json`）。storage の結果は [#1533 の実測](1533-mixed-lists.md)。

**境目は storage と同じで、1.21.4 と 1.21.5 の間。** 1.21.5 と 26.3 では、3 つの場所のどれも `append`・`prepend`・`insert`・添字とフィルタの `set`・入れ子・`execute store` が成功し、型の混ざったリストになる。1.21.4 は拒む。

### 1.21.4 のアイテムだけの違い

1.21.4 のアイテムは、`custom_data` の中の int だけのリストを int 配列に変えて持つ（1.20.5 で測った [#1418](../09-コマンドの文法-Java-26-3/1418-item-tag-writes.md) と同じ）。そのため、整数のリストへの命令の結果が storage・marker と違う。文字列のリストでは、`append` などの拒み方は marker と同じだった。

| 前の状態 | 命令 | storage・marker | アイテムの `custom_data` |
| --- | --- | --- | --- |
| `[1]` | `append value 2b` | 失敗、変化なし | `[1,2]` |
| `[1,2]` | `l[0]` へ `execute store result … byte 1`（7） | 結果 7 を返すが、変化なし | `[7,2]` |
| `[1,2]` | `l[] set value "x"` | 結果 2、`["x","x"]` | 失敗、変化なし |
| `[1]` | `l[{a:1}].b set value 2` | 関数の残りの行ごと止まる（marker も同じ） | 失敗し、関数は続く |

### 容器の `Items` に複合タグでない値を入れたとき

`[{Slot:0b,…},{Slot:1b,…}]` に対して `Items append value 1` と `Items[0] set value "x"` を実行した。1.21.4 はどちらも失敗し、容器は変わらない。1.21.5 と 26.3 はどちらも成功する。26.3 の `append` では元の 2 個が残ったが、1.21.5 では 1 個だけになった。3 つの版の記録のうち、1.21.5 と 26.3 で違ったのはこの値だけ。

### 説明文の行

`["one","two"]` の落下アイテムに `lore[0] set value {text:"new"}` と `lore append value {text:"end"}` を実行すると、1.21.5 と 26.3 のどちらでも `["new","two","end"]` になる（[`datapack/nbt-mixed-lore`](../../../scenarios/datapack/nbt-mixed-lore.json)）。

### ランタイムの扱い

3 つの経路とも、storage と同じく変換元が 1.21.5 以降のときだけ型の違う値を受け入れる。26.3 のシナリオ 2 本と、1.21.4 のワールドを変換する [`convert/nbt-mixed-lists-1-21-4`](../../../scenarios/convert/nbt-mixed-lists-1-21-4.json) は、BDS で 3 回とも Java と一致した。`packages/bridge/src/nbt-mixed-lists.data.test.ts` が 3 つの版の記録と中核（ブロックと marker）を照合する。

1.21.4 のアイテムの int 配列への変化は [#1619](1619-item-number-lists.md) で再現した。再現しないものは、1.21.4 で関数の残りごと止まる動き（その命令だけを失敗させる）、1.21.5 で `Items` の元のアイテムが減る動き（26.3 と同じに残す）。
