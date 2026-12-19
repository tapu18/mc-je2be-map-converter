# 複数の BE ブロック ID に分かれる `fill … replace`（#1085）

対象: Java 26.3、BDS 1.26.70.3、Geyser mappings `03224e6f18805cfccff3bea37770320cb62193d2`。
根拠: シナリオ `datapack/fill-replace-split`（関数）と `convert/fill-replace-chain`（コマンドブロックのチェーン）。連続 3 回、スコアとブロックが Java の記録と一致した。BDS の応答の値は、同じ形の命令を検証ブリッジから直接実行して読んだ。

## `fill` の結果の値

| 命令 | Java の結果 | BDS の `successCount` |
| --- | ---: | ---: |
| 空気の 5 ブロックを `stone` にする | 5 | 1 |
| 5 ブロックのうち 2 ブロックがすでに `stone` | 3 | 1 |
| `replace` の条件に一致するブロックがない | 失敗（0） | 0 |
| 一致するブロックがすべて、置く状態と同じ | — | 0 |

- BDS の `successCount` は変更数ではなく、1 ブロックでも変われば 1 になる。ID ごとの `fill` の `successCount` を足しても Java の結果にならない。
- Java は、すでに置く状態と同じブロックを数えない。`light[level=0,5,15,9]` に `fill … light[level=5] replace light` を実行すると 3、水源 2 つと流水 2 つに `fill … water replace water` を実行すると 2 になる。

## 水と溶岩

- BDS では、`flowing_water`・`flowing_lava` で置いた流体も、`fill … replace water`・`replace lava` の条件に一致する（水位 0・1・3・8 の水、0・4 の溶岩）。`replace flowing_water`・`replace flowing_lava` に一致するブロックはなく、`successCount` は 0 だった。関数の中で同じ tick に置いた流体も同じ。
- 実測済みの Chunker と対応表の組み合わせで変換すると、#340 の差し替えにより、条件は静止の ID 1 つになる。対応表だけで調べると（`new MappingLookup(tables)`）、水・溶岩の条件は複数の ID に分かれて見える。

## 光源ほか

- `light` は `light_block_0`〜`light_block_15` に分かれ、BDS の 1 回の `fill` では一つの明るさしか選べない。ID ごとに実行すると、16 回の合計で Java と同じブロックが置き換わる。水没した `light` も一致する。
- 置くブロックと同じ ID の条件を先に実行する。後に回すと、先の `fill` が置いたブロックにも一致する。
- ハーフブロック（`type=double` だけ別の ID）も同じ方法で一致した。
