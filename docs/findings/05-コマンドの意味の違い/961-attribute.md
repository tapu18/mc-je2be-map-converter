# `attribute` の結果値と BE の動きへの反映（#961）

Java 26.3（プレイヤーは Carpet の擬似プレイヤー）と BDS 1.26.70.3（SimulatedPlayer）で測り、同じシナリオで照合した。

## Java 26.3

| 事実 | 根拠 |
| --- | --- |
| 値は `(基本値 + add_value の合計) × (1 + add_multiplied_base の合計) × Π(1 + add_multiplied_total)` を属性ごとの範囲に収めたもの。結果値は値に倍率を掛けて 0 方向に切り捨てる。基本値は範囲の外でもそのまま保持する | `scenarios/datapack/attribute.json`、`poc/attribute/results.java.json` |
| `modifier add` は、同じ ID があれば計算の種類や値が違っても失敗する。ない ID の `remove`・`value get` は失敗する。`base reset` は基本値が既定のままでも成功し、結果値は 1 | 同上 |
| 対象の種類にない属性、生き物でない対象、対象なしは失敗する。属性を持つエンティティは 93 種類 | 同上 |
| 最大体力を下げても、現在の体力が下がるのはエンティティ自身の tick。同じ関数の中で読むと元の体力のまま。上げても回復しない | `scenarios/datapack/attribute.json` |
| 効果（移動速度・体力増強など）、防具、クリエイティブの届く距離は、`get` の値に入り `base get` には入らない | 同上、`results.java.json` の `effects`・`equipment` |
| 召喚した mob は `follow_range` に乱数の修飾子 `minecraft:random_spawn_bonus` を持つ | `results.java.json` の `random` |

## BDS 1.26.70.3

| 事実 | 根拠 |
| --- | --- |
| `minecraft:movement` の `setCurrentValue` は歩く速さに効く（擬似プレイヤーの歩行は 0.1 で 4.317、0.05 で 2.159、0.2 で 8.634、0 で 0 ブロック/秒）。速度の効果やダッシュの開始・終了で、既定値に倍率を掛けた値へ戻る | `poc/attribute/results.bedrock.json` の `movement` |
| `health_boost` は 1 段階につき最大体力を 4 上げ、回復はしない。消えると現在の体力が元の最大体力まで切られる | 同 `health` |
| `entityHurt` の before イベントのダメージは防具で減った後の値で、書き換えた値がそのまま減る。ダイヤモンドの防具一式（20/8）では 8 が 2.24、10 が 3、1 が 0.21 になり、Java の防具の式と一致した。落下と魔法は防具で減らない | `poc/attribute/results.bedrock.json` |
| 落下 3.5 ブロックで 1、5 ブロックで 2、10.5 ブロックで 7 のダメージ | 同上 |

## 変換後の動き

全 12 形の成否・結果値、40 属性の既定値・基本値・修飾子・範囲は Java と一致し、再起動後も残った（`scenarios/datapack/attribute.json`、`attribute-restart.json`）。40 属性の分類は `packages/core/src/features/attribute/loss.ts` と[台帳](../../compatibility-verdicts.jsonl)にある。

| 扱い | 属性 | BDS で確かめたこと |
| --- | --- | --- |
| 動きに反映する（8） | `max_health` | 4 の倍数へ切り上げた `health_boost` と現在の体力の切り下げ。`effect clear` で切られた体力も戻る。防具立ては対象外 |
| | `movement_speed` | 0・半分・2倍の歩行、速度の効果とダッシュを重ねた値 |
| | `attack_damage`・`armor`・`armor_toughness` | 擬似プレイヤーの攻撃で減る体力（5 の攻撃が防具 20・強度 8 で 1.25） |
| | `fall_damage_multiplier` | 7 ブロックの落下を 0・0.5・2 倍にした後の体力が Java と一致 |
| | `name_tag_distance`・`flying_speed` | 値を設定できることだけ。見え方と飛ぶ速さは確かめていない |
| 一方向だけ反映し、反対は警告する（3） | `entity_interaction_range` | 0 にすると攻撃が取り消される。長くする方は警告 |
| | `block_interaction_range` | 長くする方は警告。短くしたときの取り消しは実クライアントで確かめていない |
| | `safe_fall_distance` | 6 にした落下後の体力が Java と一致。3 より低くする方は警告 |
| 値だけを保持し、変更する行を警告する（29） | 残りの属性 | 固定した安定版 Script API の型定義に、変える手段が見当たらない。近似は #1205 |

警告は変換レポートに `attribute <ID>: <理由>` の形で出る。

## Java と違う点

- `follow_range` の乱数の修飾子は付けない。武器の修飾子は `attack_damage`・`attack_speed` の `get` に入らない（#1205）。
- 召喚時や保存データの `attributes` は読まない（#1206）。
- Carpet の擬似プレイヤーは死亡後に入り直す形になり、通常の復活を測れなかった。復活後に何が残るかは確かめていない（#1205）。

## 再測定

`JE2BE_ATTRIBUTE_RESULTS=1` を付けて `poc/attribute/java.servers.test.ts` と `poc/attribute/bedrock.servers.test.ts` を実行すると、結果を書き直す。攻撃・防具・速度の結合テストは `packages/runtime-host/src/attributes.servers.test.ts`。
