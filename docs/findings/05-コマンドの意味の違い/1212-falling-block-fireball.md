# 落下ブロック・火の玉・額縁の召喚（#1212）

Java 26.3 と BDS 1.26.70.3 で測った。値は [`poc/summon-falling`](../../../poc/summon-falling)（`results.java.json`・`results.bedrock.json`）、製品の照合はシナリオ [`datapack/summon-falling`](../../../scenarios/datapack/summon-falling.json)（関数・再起動）と [`convert/summon-runtime`](../../../scenarios/convert/summon-runtime.json)（コマンドブロック）。

| 種類 | 扱い |
| --- | --- |
| `falling_block` | 中身のブロックを入れたストラクチャーで出し、着地とダメージをランタイムが Java の規則で行う |
| `fireball` | BE の定義を、召喚できるようにした写しに置き換えて出す |
| `item_frame`・`glow_item_frame` | #1222 で召喚できるようにした（[召喚した額縁](../04-Script-API/1222-summoned-frames.md)） |

## 落下ブロック

### Java の動き

- `BlockState` は `"id"` か `{id, properties}`。以前の `{Name, Properties}` や読めない値は砂になる。
- 落下は 1 tick に 0.04 ずつ速くなる。9 ブロック上から落とすと、23 tick 目に個体が消えてブロックが置かれる。
- 水・草・1 段の雪は置き換える。たいまつ・ハーフブロック・カーペットの上や、固体ブロックの中では置けず、アイテムになる。
- `DropItem:0b` ではアイテムも出ない。`CancelDrop:1b` では何も置かれない。
- 下向きの鍾乳石は着地で必ず壊れ、アイテムになる。
- `HurtEntities:1b` の金床は、着地で欠けた金床になることがある。無作為で、下に相手がいなくても起きる。
- ダメージは `HurtEntities:1b` のときだけ入る。測った値は、切り捨て（切り上げ（落下距離 − 1）× `FallHurtAmount`）を `FallHurtMax` で抑えた値に一致する。

### BE の動き

- ストラクチャーの個体の NBT `FallingBlock:{name, states, version}` で中身を指定できる。
- 毎 tick の高さと、アイテムになる tick は Java と同じ。
- 接地も同じ 23 tick 目だが、ブロックを置いて消えるのは 26 tick 目になる。
- ダメージは入らない。`DropItem`・`CancelDrop` に当たる値はない（たいまつの上では必ずアイテムが出る）。

ランタイムは接地した tick にブロックを置いて個体を消し、置く前にダメージを与える。`NoGravity` は、落下アイテムと同じく上向きの力を毎 tick 加えて再現する。金床が欠けるのは再現せず、必ず元の金床を置く。

コマンドブロックの照合では、着地したレッドストーンブロックが隣のコマンドブロックを動かすのが BE で 3 tick 遅い。`setblock` で置いたときも同じ 3 tick なので、着地のずれではない。

## 火の玉

- 両版とも、`Motion` を渡さない火の玉はその場に止まり、`kill` で消える。
- `Motion` を渡すと、Java では毎 tick 加速し、BE では同じ速さで進む。ランタイムは加速を足さず、変換レポートに警告を出す。
- BE の定義を `is_summonable: true` にした写しをパックに入れると、`summon` でも `spawnEntity` でも出る。写しは、火の玉を召喚しうるコマンドがあるワールドにだけ入れる。

## 額縁

BE の額縁はブロックで、同じ場所にエンティティはない。タグを付けられず、セレクタで選べない。
`minecraft:inventory` 部品もないが、`Block.getItemStack(1, true)` は中のアイテムを返す（説明に `(+DATA)` が付く）。

配布マップの `summon item_frame` 8 行はすべてタグ付きで、後の行がタグで選んで中身を調べる。ブロックを置くだけでは動かない。#1222 で、ブロックと専用エンティティを組にして再現した（[召喚した額縁](../04-Script-API/1222-summoned-frames.md)）。
