## marker の data・落下ブロックの BlockState・active_effects の nbt=（#1423）

Java 26.3・1.20.4 と BDS 1.26.71.1 で照合した。26.3 はシナリオ [`datapack/nbt-selector-fields`](../../../scenarios/datapack/nbt-selector-fields.json)、1.20.4 の書き方（許諾作品と同じ形）は [`nbt-selector-legacy.servers.test.ts`](../../../packages/bridge/src/nbt-selector-legacy.servers.test.ts)。どちらも条件ごとに `nbt=` と `nbt=!` の数を比べ、すべて一致した。

### Java の保存の形

| 項目 | 実測 |
| --- | --- |
| 26.3 の `BlockState` | 状態がないか、すべて既定値なら `"id"` の文字列。1つでも既定値と違えば、`{id, properties}` に全部の状態が入る。`"minecraft:oak_log"` の条件は、`axis` が `y` の個体だけに一致する |
| 1.20.4 の `BlockState` | `{Name:"minecraft:oak_log"}` は、状態に関係なく両方の原木に一致する。状態のないブロックに `Properties:{}` を付けると一致しない |
| 26.3 の marker の空の `data` | キーがない。`{data:{}}` に一致せず、`nbt=!` では一致する |
| `active_effects` | 並び順に関係なく、書いた効果をすべて持つ個体に一致する。`{id:"levitation"}` のように名前空間を省くと一致しない |

### 自然に落ちたブロック

[`poc/falling-block-kind`](../../../poc/falling-block-kind)（`results.bedrock.json`）で、BE のスクリプトから種類がわかるかを確かめた。

- 個体の部品・名前・タグ・翻訳キーのどれにも種類は出ない。`entitySpawn` の時点で、元の位置のブロックはもう空気になっている。
- 上に積まれたブロックは、下のブロックが落ち始めた tick にはまだ残っている。
- ストラクチャーで個体を複製して `kill` しても、アイテムは落ちない。複製を着地させればブロックになるが、3 tick より長くかかる。同じ tick の判定には使えない。

そこで、落ちるブロックの位置をランタイムが先に覚える。`setblock`・`fill`・`clone`・構造物の配置と、プレイヤーの設置・破壊、爆発のたびに、書いた位置とその上に積まれたブロックを調べる。個体が現れたら、その位置の記録で種類を決め、個体に保存する。`setblock`・`fill`・`clone` で置いた砂、支えを消して落ちた砂の列、着地してからもう一度落ちた砂を Java と同じに選べた。

ピストンで支えを失った砂などは記録がなく、条件の行は理由を付けて失敗する。一致しないとみなすと、消えるべき砂が黙って残るため。
