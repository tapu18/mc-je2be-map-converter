# damage（#962）

Java 26.3 と BDS 1.26.70.3（`@minecraft/server` 2.11.0）で照合した。値は [`poc/damage`](../../../poc/damage)（`results.java.json`・`results.json`）、製品の照合はシナリオ [`datapack/damage`](../../../scenarios/datapack/damage.json)・[`datapack/damage-types`](../../../scenarios/datapack/damage-types.json)・[`datapack/damage-players`](../../../scenarios/datapack/damage-players.json)・[`datapack/damage-attributes`](../../../scenarios/datapack/damage-attributes.json)・[`convert/damage-chain`](../../../scenarios/convert/damage-chain.json)。

## Java の成否

成功の結果値は量によらず 1、失敗は 0。

| 形 | 結果 |
| --- | --- |
| 対象・`by`・`from` のどれかがいない | 失敗 |
| 無敵時間（ダメージから 9 tick 後まで）で、前の量以下 | 失敗。前の量より大きければ成功し、差だけ減る。10 tick 後から全量 |
| 量 0 | モブは成功して体力は減らず、無敵時間は始まる。プレイヤーは失敗 |
| 耐性 V で 0 になる | 成功 |
| 火炎耐性と火の種別、ダメージのゲームルールを切ったプレイヤー | 失敗 |
| `Invulnerable` のモブ、クリエイティブ・スペクテイターのプレイヤー | `out_of_world`・`generic_kill` だけ成功 |
| アイテム・経験値オーブ | 成功。体力は 5 で、減らした後に整数へ切り捨てる（0.001 を5回でも消える） |
| ボート・トロッコ | 成功。量 100 で消え、1 では残る |
| エンドクリスタル | 成功して消える（量 0 でも）。`on_fire` は失敗 |
| `marker`・`interaction`・`block_display`・矢・TNT・落下ブロック | 失敗 |
| 額縁 | 成功して消える（量 0 でも） |

防具立ては種別で決まる。

| 種別 | 結果 |
| --- | --- |
| `generic`・`mob_attack` など | 失敗し、残る（量 100 でも） |
| `out_of_world`・`generic_kill` | 失敗を返すが消える |
| 爆発 | 失敗を返すが壊れる |
| `arrow` など | 成功し、壊れる |
| `player_attack` など | 1 回目は成功して残る。続けて当てると壊れる |
| `Invisible` の防具立て | `arrow` でも失敗し、残る |

## 属性との関係

量に効くのは対象の防具だけ。`by` のモブの `attack_damage` を 20 にしても 3 は 3 のままで、`fall` の種別に `fall_damage_multiplier`（0）と `safe_fall_distance`（50）は掛からない。ランタイムは #961 の属性の反映のうち、防具だけを `damage` に使う。

## プレイヤーの難易度補正

6 のダメージが、イージー 4、ノーマル 6、ハード 9、ピースフル 0（失敗）になる。補正が付くのは、攻撃者が「プレイヤー以外の生物」のときと、攻撃者によらず爆発・`sonic_boom` のとき。攻撃者のない `mob_attack` やプレイヤーの `mob_attack` には付かない。

## BDS の applyDamage

- 防具・耐性・衝撃吸収・無敵時間の計算は、原因を選べば Java と同じ値になった。ダイヤの防具一式で 10 が 3 になる。
- 小数を受け取り、体力も小数で減る（0.001 も）。BE の `/damage` は整数しか受け取らない（#359）。
- 無敵時間で吸収されたダメージにも `true` を返す。`beforeEvents.entityHurt` は `applyDamage` の中で同期して呼ばれ、吸収されたときは呼ばれない。ランタイムはこれで成否を決める。
- 攻撃者がプレイヤー以外の生物（防具立てを含む）なら難易度の補正が付く。矢・ボート・アイテムを攻撃者にしても、`damagingProjectile` を使っても付かない。爆発だけの補正もない。足りない分はランタイムが掛ける。
- 攻撃者を渡すと、`campfire` 以外は種別によらず約 0.4 押し出す。直後の `clearVelocity` で打ち消せる。`applyKnockback` は水平 0.4 を渡すと 0.2 になる。
- `void`・`starve` は耐性を無視する。`override`・`selfDestruct` は無敵時間も無視し、`selfDestruct` は衝撃吸収も無視する。
- `suffocation` は常に拒まれる。`projectile` は原因として渡せず、`damagingProjectile` で指定する。
- クリエイティブ・スペクテイターのプレイヤー、防具立て、アイテム、経験値オーブ、矢、TNT には `false` を返し、何も起きない。クリエイティブのプレイヤーの体力は `setCurrentValue` で減らせ、0 にすると倒れる。

## 種別と原因の対応

`packages/core/src/features/damage/types.ts` に全 51 種の表を置く。次の種別は BE に当たる原因がなく、防具を無視し効果は受ける `flyIntoWall` で与える。量と成否は一致するが、死亡メッセージが変わるため、変換レポートに `CMD_DAMAGE_CAUSE`・`DP_DAMAGE_CAUSE` を出す：`generic`（種別の省略を含む）、`cramming`、`dragon_breath`、`in_wall`、`outside_border`。

## 残る差

- ハスクなど元から防具値のあるモブが防具を着ると、Java は合計（22）、BDS は防具だけ（20）で計算する。10 のダメージが Java は 2.2、BDS は 3 になる。
- `on_fire`・`in_fire`・`campfire` が防具立てに火をつけ、体力を減らす動きは再現しない（成否は同じ失敗）。
- データパック独自のダメージ種別は未対応で、行は失敗する（#1207）。
