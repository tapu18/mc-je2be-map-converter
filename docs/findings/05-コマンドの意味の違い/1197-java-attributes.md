# Java 26.3 の属性の値域と、種別ごとの基礎値（#1197）

Java 26.3 サーバー（Carpet、時間を `tick freeze` で止めて計測）で、`registries.json` の 40 属性と 161 種のエンティティを測った。

- **表**：[java-attributes.ts](../../../packages/core/src/features/attribute/java-attributes.ts)（`JAVA_ATTRIBUTES`・`javaDefaultAttribute`・`JAVA_SPAWN_BASES`）
- **照合テスト**：[java-attributes.servers.test.ts](../../../packages/bridge/src/java-attributes.servers.test.ts)。`JE2BE_ATTRIBUTE_RECORD=1` を付けると表と[結果](../../../poc/attribute/results.java.json)を書き直す

## 値域

- `base set` は値域の外の値もそのまま受け付け、`base get` は入れた値を返した。`get` だけが値域に収まった値を返した（±1,000,000,000,000 を入れて、40 属性とも同じ）。
- `base set -1e300` のような指数表記は構文エラーになった。

## 属性を持つ種別

- 属性を持つのは生き物 92 種とプレイヤー。残る 67 種（ボート、投射物、表示エンティティなど）は `attribute` が「対象にできないエンティティ」で失敗した。`fishing_bobber` は `summon` できず、測っていない。
- 26 属性は 93 種すべてが持つ。`follow_range` は `armor_stand`・`mannequin`・プレイヤーにない。
- 次の 9 属性はプレイヤーだけが持つ：`attack_speed`・`block_break_speed`・`block_interaction_range`・`luck`・`mining_efficiency`・`sneaking_speed`・`submerged_mining_speed`・`sweeping_damage_ratio`・`waypoint_receive_range`
- `spawn_reinforcements` は `drowned`・`husk`・`zombie`・`zombie_villager`・`zombified_piglin` だけが持つ。

## 既定値と違う基礎値で現れる種別

`base reset` は種別の既定値に戻す。召喚直後の値に戻すのではない。NBT を付けた `summon` は出現時の抽選をしないため、NBT なしの召喚と値が違うことがある。

| 種別 | 属性 | NBT 付きの召喚 | NBT なしの召喚（30 体） |
| --- | --- | --- | --- |
| `horse` | `max_health`・`movement_speed`・`jump_strength` | 既定値 | 個体ごとの抽選 |
| `donkey`・`mule`・`llama`・`trader_llama` | `max_health` | 既定値（53） | 個体ごとの抽選（観測した値は 15〜30 の整数） |
| `skeleton_horse` | `jump_strength` | 既定値 | 個体ごとの抽選 |
| `zombie_horse` | `jump_strength`・`movement_speed` | 既定値 | 個体ごとの抽選 |
| `zombie`・`husk`・`drowned`・`zombie_villager` | `spawn_reinforcements` | 既定値（0） | 個体ごとの抽選（観測した値は 0〜0.1 未満） |
| `panda` | `max_health`・`movement_speed` | 既定値 | 個体により 10・0.07 になる |
| `wither_skeleton` | `attack_damage` | 既定値（2） | 4 |
| `goat`・`hoglin`・`zoglin` | `attack_damage` | 既定値。子どもは 1・0.5・0.5 | 子どもかどうかで決まる |
| `slime`・`magma_cube`・`sulfur_cube` | `max_health`・`movement_speed`。`sulfur_cube` 以外は `attack_damage`、`magma_cube` は `armor` も | 大きさ 1 の値 | 大きさで決まる |

大きさ（保存データの `Size` + 1）が 1・4・8 のときの値：

| 種別 | `max_health` | `movement_speed` | `attack_damage` | `armor` |
| --- | --- | --- | --- | --- |
| `slime` | 1・16・64 | 0.3・0.6・1.0 | 1・4・8 | 0 |
| `magma_cube` | 1・16・64 | 0.3・0.6・1.0 | 1・4・8 | 3・12・24 |
| `sulfur_cube` | 4・16・32 | 0.3・0.6・1.0 | 持たない | 0 |

これらの既定値（`base reset` の戻り先）は、`slime` が 20・0.7・2、`magma_cube` が 20・0.2・2、`sulfur_cube` が 20・0.7 で、どの大きさの値とも対応しない。

`Owner` を NBT で与えても、どの種別の基礎値も変わらなかった。手懐けた後の値は測っていない。

## 召喚時に付く修飾子

NBT なしの召喚では基礎値と `get` の値が違う個体があり、基礎値の表だけでは `get` の結果を再現できない。

| 属性 | 種別 |
| --- | --- |
| `follow_range` | `follow_range` を持つ 90 種のうち、`cave_spider` を除く 89 種 |
| `knockback_resistance` | `drowned`・`husk`・`zombie`・`zombie_villager`・`zombified_piglin` |
| `movement_speed` | 子どもの `drowned`・`husk`・`piglin`・`zombie`・`zombie_villager`・`zombified_piglin` |

`zombie_villager` 1 体では `max_health` も 20 から約 42.2 に上がった（難易度 hard、30 体中）。これは表を作る前の予備の計測で見た値で、記録には残っていない。

## 既存の表との整合

`JAVA_DEFAULT_HEALTH`（#665、88 種）は、`sulfur_cube` を除いて `max_health` の既定の基礎値と一致した。`sulfur_cube` は NBT なしだと 30 体とも大きさ 2 で現れて Health が 8 になり、既定の基礎値 20 とは違う。照合は [java-default-health.test.ts](../../../packages/converter/src/java-default-health.test.ts) にある。
