# `spawnEntity` で出した牛が子になることと、雪玉の外れ（#1156）

BDS 1.26.70.3、`@minecraft/server` 固定版で測定した。平坦ワールド（`Generator=2`）の y=79 に石を敷き、`packages/runtime-host/src/advancement-conditions.servers.test.ts` の検証パックで測った。数えるための変更は一時的なもので、残したのは試行ごとの事象の出力（`CONDITION_EVENT`）と下の対処。

## 測定

| 測ったこと | 結果 |
| --- | --- |
| `dim.spawnEntity("minecraft:cow", …)` を 400 回出し、`hasComponent("minecraft:is_baby")` を数えた | 22 体（約 5.5%）が子牛 |
| `credit_snowball` の試行（牛 12.5, 80, 8.5、豚 12.5, 80, 12.5。雪玉を牛の y+0.7、z−1.8 に出し +z へ速さ 1 で撃つ）を 1 回の BDS で 100 回、出現は既定のまま | 子牛 6 回はすべて雪玉が牛に当たらず豚に当たり、`killed_*` が付かなかった。大人の牛 94 回はすべて牛に当たった |
| `spawnEvent: "minecraft:entity_born"` で牛を子にした | 雪玉は牛の上を通り過ぎて豚に当たり、`credit_snowball` が `[]` になった。矢（`kill_arrow`、同じ撃ち方）は子牛にも当たった |
| 大人の牛に雪玉が当たったとき | 発射の 2 tick 後に `entityHurt`（damage 0、cause `projectile`、`damagingEntity` は雪玉）。牛は押されて z が 8.5 から 5 tick 後に 9.3、25 tick 後に 10.6 へ動いた |

- `spawnEntity` の識別子に `<minecraft:entity_born>` を付ける書き方は、`InvalidArgumentError`（「Spawn event set via the entity identifier is deprecated, use spawnEvent in SpawnEntityOptions instead」）で拒まれた。
- CI で `credit_snowball` が `[]` になった失敗（PR #1149・#1177・#1194・#1254）と同じ形は、子牛で再現した。

## テストでの扱い

- 試行で使う牛と豚は、子なら消して出し直す。
- 飛び道具の手順は、狙った相手に当たった `entityHurt` を待ってから次へ進む。20 tick 当たらなければ、相手の状態を添えて誤りにする。
- 期待と食い違った試行と、誤りで止まった試行の事象（`hurt`・`die`・`remove`・各手順の前の相手の状態）をテストの出力に出す。
