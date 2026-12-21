# Java の 40 属性を BE の実際の挙動に反映できる範囲（#1197）

BDS 1.26.70.3、安定版 `@minecraft/server` 2.11.0 で 2026-12-21 に測った。Java 側の値域と既定値は[別の記録](../05-コマンドの意味の違い/1197-java-attributes.md)にある。

- **テストと結果**：[bedrock.servers.test.ts](../../../poc/attribute/bedrock.servers.test.ts)、[results.bedrock.json](../../../poc/attribute/results.bedrock.json)
- **mob**：Beta APIs を無効にしたワールドで測った。
- **プレイヤー**：GameTest の試験用プレイヤーを使った。動かすパックだけがベータで、測る側は安定版のスクリプト。実クライアントでの動きと見た目は測っていない。

## 分類

「可」は、書き換えると BE の実際の挙動が変わったもの。「なし」は、挙動を変える手段を実測で確かめられなかったもので、ランタイムが値だけを持ち、変換レポートで警告する対象になる。

| 属性 | 反映 | 手段と制限、または「なし」の理由 |
| --- | --- | --- |
| `movement_speed` | 可 | `minecraft:movement` の `setCurrentValue`。値の対応は[移動速度](#移動速度) |
| `sneaking_speed` | 可（近似） | プレイヤーの `movement` を書き換える。スニーク中も値に比例して動いた。スニークしている間だけ書く必要がある |
| `movement_efficiency` | 可（近似） | ソウルサンドの上でも、プレイヤーの速さは `movement` に比例した。減速する床の上にいる間だけ書く必要がある |
| `water_movement_efficiency` | 可（近似） | `minecraft:underwater_movement`。ドラウンドと試験用プレイヤーで値に比例した。Java の 0〜1 の割合とは単位が違う |
| `max_health` | 可（制限が大きい） | `health_boost` の効果で、BE の既定値から 4 刻みで増やすだけ。減らせない。[体力](#体力と吸収) |
| `max_absorption` | 可（制限が大きい） | `absorption` の効果の強さで吸収量が決まる（強さ 1 で 8）。上限だけを変える手段はなく、残量も読めない |
| `attack_damage` | 可 | `beforeEvents.entityHurt` の `damage` を攻撃者の値に書き換える。小数も効く。[ダメージ](#ダメージ) |
| `armor`・`armor_toughness` | 可（近似） | 同じイベントで `damage` を増減する。値は BE の防具で減った後のものなので、Java の式の結果との比で直す |
| `fall_damage_multiplier` | 可 | `cause` が `fall` のときの `damage` に掛ける |
| `safe_fall_distance` | 可（増やす方向だけ） | 同じイベントで減らすか取り消す。2.5 ブロックの落下ではイベントが出ず、減らす方向はイベントだけでは扱えない |
| `knockback_resistance`・`explosion_knockback_resistance` | 可 | `afterEvents.entityHurt` の次の tick に `clearVelocity`。割合で弱めるときは消した後に `applyKnockback`。[ノックバック](#ノックバック) |
| `attack_knockback` | 可（近似） | 攻撃を受けた側に `applyKnockback`。強さで移動量が変わる |
| `gravity` | 可（近似） | 空中にいる間、毎 tick `applyImpulse`。[重力とジャンプ](#重力とジャンプ) |
| `jump_strength` | 可（近似） | 離陸した tick に `applyImpulse`、または `jump_boost` の効果。プレイヤーだけ測った |
| `block_break_speed`・`mining_efficiency` | 可（近似） | `haste`・`mining_fatigue` の効果。段階的にしか変えられない |
| `burning_time` | 可（近似） | `extinguishFire` の後に `setOnFire`。先に消さないと、短い時間は無視された |
| `entity_interaction_range` | 可（縮める方向だけ） | 距離を見て `beforeEvents.entityHurt` を取り消す。攻撃以外と、伸ばす方向は測っていない |
| `block_interaction_range` | 可（縮める方向だけ） | 距離を見て `beforeEvents.playerBreakBlock` を取り消す。破壊以外と、伸ばす方向は測っていない |
| `flying_speed` | なし | `minecraft:flying_speed` は `allay`・`bee`・`happy_ghast` だけにあり、書けて読み返せる。しかし `bee` と `allay` では 0 や 1 にしても移動量に一定の差が出なかった。`happy_ghast` の移動は測っていない |
| `name_tag_distance` | なし | `nameplateRenderDistance`（初期値 64）は書けて読み返せるが、描画はクライアント側で、見え方を確かめていない |
| `waypoint_transmit_range`・`waypoint_receive_range` | なし | `locatorBar` に mob の印を距離の範囲付きで登録できたが、距離で消えるかなどの見え方を確かめていない |
| `scale` | なし | `minecraft:scale` は子どもなど一部の個体だけにあり、読み取り専用。イベントで大人にすると変わるが、任意の値にはできない |
| `oxygen_bonus` | なし | `minecraft:breathable` の `totalSupply` は読み取り専用 |
| `friction_modifier` | なし | `minecraft:friction_modifier` は `sulfur_cube` だけにあり、API の型定義では読み取り専用 |
| `follow_range`・`tempt_range` | なし | 安定版の型定義に、対応する成分も書き込み先もない |
| `step_height` | なし | 同上 |
| `air_drag_modifier`・`bounciness` | なし | 同上 |
| `attack_speed`・`sweeping_damage_ratio` | なし | 同上 |
| `luck` | なし | 同上 |
| `spawn_reinforcements` | なし | 同上 |
| `submerged_mining_speed` | なし | 同上 |
| `below_name_distance`・`camera_distance` | なし | 同上 |

どの種類の mob にもある成分は `health`・`movement`・`underwater_movement`・`lava_movement` だけだった。`knockback_resistance`・`attack`・`absorption`・`push_through` は、召喚できた全種類で取得できなかった。Java に `lava_movement` に当たる属性はない。

## 移動速度

| 対象 | 値 | 速さ（ブロック/tick） |
| --- | --- | --- |
| 村人を追うゾンビ | 0・0.115・0.23（既定）・0.46 | 0・0.029・0.114・0.454 |
| 水中で村人を追うドラウンド | 0・0.06（既定）・0.12 | 0・0.068・0.135 |
| 試験用プレイヤー | 0・0.05・0.1（既定）・0.2 | 0・0.108・0.216・0.432 |

- 歩く mob の速さは値のほぼ 2 乗、水中の mob とプレイヤーはほぼ比例。
- 3 つの成分はどれも 0 以上なら 10 億でも受け付け、負の値は例外になった。Java の値域の上限 1024 は超えない。
- **速度の効果は書いた値を消す。** プレイヤーの `movement` を 0.2 にして `speed`（強さ 1）を付けると 0.14（既定値 0.1 の 1.4 倍）になり、効果が切れると 0.1 に戻った。効果が付いたとき・切れたときに書き直す必要がある。

## 体力と吸収

- `effectiveMax` は読み取り専用で、`setCurrentValue` に最大値を超える値を渡すと例外になる。
- `health_boost` の強さ 0・1・4・255 で、牛の最大体力 10 は 14・18・30・1034 になった。体力は自動では増えず、`setCurrentValue` で満たせる。
- 効果を外すと最大値も体力も 10 に戻った。
- `absorption`（強さ 1）を付けた牛は、6 ダメージでは体力が減らず、続けて 6 ダメージで 4 減った。体力の成分に吸収量は出ない。

## ダメージ

| 場面 | イベントの `damage` | 書き換え | 減った体力 |
| --- | --- | --- | --- |
| ゾンビが村人を攻撃 | 3 | なし／7／4.5 | 3／7／4.5 |
| 10 ブロックの落下（牛） | 7 | なし／0.5 倍／3 倍／取り消し | 7／3.5／21／0 |
| ダイヤの胴を着たゾンビに `applyDamage(10)` | 7.6 | なし／0.5 倍 | 7.6／3.8 |

`damageSource.damagingEntity` で攻撃者を特定できた。

## ノックバック

- 村人を攻撃者にした `applyDamage` で牛は 2.07 ブロック動いた。`afterEvents.entityHurt` の中か次の tick で `clearVelocity` すると 0 になった。
- 消した後の `applyKnockback` は、強さ 0.4 で 0.83 ブロック、0.2 で 0.32 ブロック。元の攻撃と同じ距離にはならない。
- 爆発も、次の tick の `clearVelocity` でほぼ止まった。イベントの中で消すと、0.28 ブロック動いた回があった。
- イベントの中で `getVelocity` を読むと 0 で、元の速度を基準に割合を掛けることはできなかった。

## 重力とジャンプ

- 20 tick の落下距離は、牛が 14.6 ブロック、毎 tick 上向きに 0.04 を加えると 7.1、0.08 では落ちなかった。試験用プレイヤーは 13.3 と 5.8。
- 試験用プレイヤーのジャンプの高さは 1.25 ブロック。`jump_boost` の強さ 0・1 で 1.84・2.52、離陸した tick に 0.2 を加えると 2.34。

## 採掘と燃焼

- 土を壊す時間は 15 tick。`haste` の強さ 0・4 で 13・8、`mining_fatigue` の強さ 0 で 50。
- `setOnFire(10)` の後に `setOnFire(2)` を呼ぶと `true` を返すが、残り時間は 198 tick のままだった。`extinguishFire` の後なら 39 tick になった。
