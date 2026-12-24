# variant を書いた後の行の @s（#1350）

Java 26.3、BDS 1.26.71.1 で 2026-12-24 に測った。根拠はシナリオ [painting-variant-self](../../../scenarios/datapack/painting-variant-self.json) と[Java の記録](../../../scenarios/datapack/painting-variant-self.java.json)。

`execute as <絵画> run function f` の `f` で `data modify entity @s variant …` を実行した後の行を比べた。

| 後の行 | Java | BE（修正前） | BE（修正後） |
| --- | --- | --- | --- |
| `tag @s`、`@s` のスコア、`data get entity @s variant` | 同じ絵画に効く | `@s` が何も選ばない | Java と一致 |
| 続けて `variant` をもう一度書く（`data merge` を含む）、呼び出し元の関数の残りの行 | 同じ絵画に効く | 効かない | Java と一致 |
| `execute as … if function f run tag @s …` | 同じ絵画に効く | 効かない | Java と一致 |
| `execute at @s run tp @s …`、`kill @s` | 同じ絵画に効く | 効かず、絵画が残る | Java と一致 |

BE では `variant` を書くたびに絵画を置き直すので、実行中の文脈が持つ実行者の ID は消えた絵画を指す。ランタイムは古い ID から新しい ID への対応を持ち、エンティティを ID で引くときに読み替える（`packages/runtime-host/src/paintings.ts` の `currentId`）。コマンドは始まった tick の中で終わるので、対応は数 tick で捨てる。

ランタイムが置いていない絵画（BE の `summon` など）は `variant` を書けず、置き換わらない。シナリオでは絵画を `setup` ではなく関数の `summon` で置く。
