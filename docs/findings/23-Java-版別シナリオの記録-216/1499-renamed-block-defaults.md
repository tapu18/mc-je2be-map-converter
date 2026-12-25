# 改名されたブロックの省いた状態とマクロ（#1499）

2026-12-25、Java 1.20.4 で記録し、変換して BDS 1.26.71.1 で実測した。シナリオは [convert/renamed-block-1-20-4](../../../scenarios/convert/renamed-block-1-20-4.json)。#1448 で見つけた「状態を省いた `chain` が置かれない」を直した後の結果。

| 文（1.20.4 のワールド） | 実行する場所 | Java と BE |
| --- | --- | --- |
| `setblock … minecraft:chain[axis=x]`、`fill … minecraft:chain` | コマンドブロック | 一致 |
| `setblock … minecraft:chain[axis=z]`、`fill … minecraft:chain`、`fill … minecraft:chain[axis=x] replace minecraft:air` | 関数 | 一致 |
| `clone … filtered minecraft:chain` | 関数 | 一致 |
| `execute if block … minecraft:chain`、`minecraft:chain[axis=x]` | 関数 | 一致 |
| `$setblock $(x) … minecraft:chain[axis=z]`、`$execute if block $(x) … minecraft:chain[axis=z]` | マクロ | 一致 |

マクロの `if block` は、省いた状態の既定値を直しただけでは BE で成立しなかった（スコア `#macro` が Java は 1、BE は値なし）。実行時に読むブロックの表を、型紙に残った元の名前 `chain` で絞っていて、`iron_chain` の行が入らないため。型紙を今の名前に直してから絞ると一致した。
