# 中身入りの飾り壺の置き換え（#1167）

Java 26.3 と BDS 1.26.70.3、`@minecraft/server` 2.11.0 で 2026-12-21 に測った。

根拠の欄の意味は次のとおり。

- **シナリオ**：[datapack/decorated-pot](../../../scenarios/datapack/decorated-pot.json)。Java の記録と、対処を入れた後の BDS が一致する
- **PoC**：[poc/pot-replace](../../../poc/pot-replace/record.ts) と[結果](../../../poc/pot-replace/results.bedrock.json)。ランタイムを使わない BDS だけの動き。CI では流さない

## 中身が落ちるか

| 操作 | Java（シナリオ） | BDS（PoC） |
| --- | --- | --- |
| `setblock`・`fill` で空気や石にする | 落ちない | 落ちる |
| `clone` で空気や石を重ねる、`clone … move` の移動元（Java は石を重ねる場合と移動元だけ） | 落ちない | 落ちる |
| `clone` で壺を重ねる | 落ちない。中身はコピー元のものになる | 同じ |
| `setblock` で向きの違う壺にする | 落ちない。中身は残る | 同じ |
| `setblock … destroy`・`fill … destroy` | 中身と壺が落ちる | 同じ |
| 構造物が空気・石を置く | **落ちる** | 落ちる |
| 構造物が NBT を持つ壺・チェストを置く | 落ちない | 壺で落ちる（チェストは PoC では未測定） |

- Java の構造物は `place template` と LOAD ストラクチャーブロックで測った。空気は両方、石とチェストは `place template` だけ。
- BDS では `Block.setType`・`setPermutation`・`Dimension.fillBlocks`・`StructureManager.place` で置き換えても中身が落ちる。壺から壺への `setPermutation` は落ちず、中身が残る。
- BDS の結果は `doTileDrops` が無効でも同じ。`destroy` で壺そのものが落ちなくなるだけだった。

## 落ちるアイテムの現れ方（BDS）

- 中身は、書き込みの呼び出しが終わった時点で、壺があったマスの中にある（PoC の `now`）。
- 置き換えた壺の上の松明は、同じ呼び出しでは落ちず、5 tick 後には落ちていた（PoC の `torch on pot`）。
- このため、書き込みの前後で壺のマスのアイテムエンティティを比べると、壺の中身だけを消せる。

## 対処の範囲

ランタイムは、置き換えの前に範囲内の壺を探し、直後に増えたアイテムを消す。`destroy` では消さない。構造物では、置かれたブロックが Java でブロックエンティティを持つ種類のときだけ消す。ランタイムを通らない置き換えと未読み込みのチャンクは[対象外](1217-pot-replace-without-runtime.md)。

壺を探す時間は、手元で1回測って、1ブロックの `getBlock` が約 4 µs、32,768 ブロックの `getBlocks` が約 20 µs だった（同じ大きさの `fill` は約 26 ms）。この測定はテストに入れていない。
