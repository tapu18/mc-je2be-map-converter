## marker・interaction・表示エンティティの `OnGround`（#1481）

Java 26.3 と BDS 1.26.71.1 を [`datapack/on-ground-without-physics`](../../../scenarios/datapack/on-ground-without-physics.json) で照合し、全件が一致した。対象は `marker`・`interaction`・`item_display`・`block_display`・`text_display`。`data get`、`nbt=`・`nbt=!`、predicate の `is_on_ground` で読んだ。

### Java の値

5 種類とも同じで、接地しているかは値に関係しない。「marker は常に `0b`」（#1481 の推定）は誤りだった。

| 操作 | `OnGround` |
| --- | --- |
| 召喚（空中・地面の上） | `0b`。数 tick 後も変わらない |
| `OnGround:1b` を付けた召喚 | `1b` のまま |
| `tp`（離れた位置、同じ位置、エンティティの位置） | 同じ tick から `1b`。その後も `1b` のまま |
| `data modify … Pos`、`rotate` | 変わらない |
| 保存と再起動 | 保存した値のまま |

BE の `Entity.isOnGround` は、空中に召喚した marker でも `true` を返した（#1423）。

### ランタイムの扱い

`Entity.isOnGround` を使わず、個体の動的プロパティに値を持つ。召喚と再配置では元の NBT の値を入れる。実行者自身を動かす `tp` の後は `1b` にする。

ランタイムが対象を知らない `tp`（セレクタで選ぶ形と、BE のコマンドのまま動くチェーン）は、最後に `0b` だった位置から動いたかで判断する。位置が変わる形は照合した。同じ位置へ動かす形は見分けられず `0b` のままになる作りで、BDS では照合していない。
