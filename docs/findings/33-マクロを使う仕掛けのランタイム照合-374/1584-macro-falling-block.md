# マクロ行の `summon falling_block`（#1584）

2026-12-26、Java 26.3（1.20.4 の行は Java 1.20.4）で記録し、BDS 1.26.71.1 で照合した。
シナリオは [datapack/macro-falling-block](../../../scenarios/datapack/macro-falling-block.json)（26.3）と [convert/renamed-block-nbt-1-20-4](../../../scenarios/convert/renamed-block-nbt-1-20-4.json)（1.20.4 から変換）。

| マクロ行 | 版 | Java | 直した後の BE |
| --- | --- | --- | --- |
| `BlockState` が固定で、座標だけが穴 | 26.3 | 着地して `gold_block` を置く | 一致 |
| `BlockState`（`oak_log[axis=x]`）が固定で、座標と `Tags` が穴 | 26.3 | 着地して `oak_log[axis=x]` を置く。落下中は `nbt={BlockState:…}` に一致する | 一致 |
| `execute positioned $(x).5 … run summon falling_block …` | 26.3 | 着地して `redstone_block` を置く | 一致 |
| `BlockState` を書かず、座標と `Tags` が穴 | 26.3 | `sand` を置く | 一致 |
| `{Name:"minecraft:chain",…}` が固定で、座標だけが穴 | 1.20.4 | `chain[axis=x]` を置く | 一致 |
| `{Name:"chain"}` が固定で、座標と `Tags` が穴 | 1.20.4 | `chain[axis=y]` を置く | 一致 |

直す前の BE では、座標だけが穴の `gold_block` の行が空気のままだった（#1584 の本文、#1545 の作業中の一時シナリオ）。
