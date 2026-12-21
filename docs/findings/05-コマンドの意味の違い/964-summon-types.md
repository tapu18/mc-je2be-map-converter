# BE の summon が拒む種類の召喚（#964）

Java 26.3 と BDS 1.26.70.3 で測った。値は [`poc/summon-types`](../../../poc/summon-types)（`results.java.json`・`results.bedrock.json`）、製品の照合はシナリオ [`summon-item`](../../../scenarios/datapack/summon-item.json)・[`summon-structure`](../../../scenarios/datapack/summon-structure.json)・[`summon-pickup`](../../../scenarios/datapack/summon-pickup.json)・[`summon-restart`](../../../scenarios/datapack/summon-restart.json)・[`convert/summon-special`](../../../scenarios/convert/summon-special.json)。

## BE で出す手段

`summon` と `Dimension.spawnEntity` はどちらも、BE の定義で召喚できない種類を拒む。

| 手段 | 種類 |
| --- | --- |
| `Dimension.spawnItem` | `item` |
| 1 体だけ入れたストラクチャーを `structureManager.place` で置く | `painting`、`area_effect_cloud`、`thrown_trident`、`shulker_bullet`、`falling_block`、`breeze_wind_charge_projectile`、`ender_pearl`、`eye_of_ender_signal`、`lingering_potion`、`llama_spit` |
| 同じ方法で出るが、次の tick に消える | `fishing_hook`、`ominous_item_spawner` |
| 同じ方法でも出ない | `fireball`、`small_fireball`、`dragon_fireball`、`wither_skull` |

ランタイムが使うのは `item`・`painting`・`area_effect_cloud`・`trident`・`shulker_bullet`。残りは #1212・#1213。

## 落下アイテム

- `Item` のない `summon item` は、Java では成功を返すが何も出ない。
- `spawnItem` は無作為の速度を付けるので、`Motion`（なければ 0）で上書きする。
- 重力は両版とも 1 tick に 0.04。`NoGravity` は同じ大きさの上向きの力を毎 tick 加えて再現する。
- BE は出したばかりのアイテムを、上下に動くまで接地とみなして摩擦を掛ける。浮かせるときは最初に 0.001 だけ余分に押す。

## 雲（`area_effect_cloud`）

- Java の既定値は `Duration` −1（終わらない）、`WaitTime` 20、`Radius` 3、`ReapplicationDelay` 20。
- `Age` − `WaitTime` が `Duration` 以上になると消える。`NBT` で渡した `Age` も数える。
- 効果は、`Age` が `WaitTime` 以上で 5 の倍数の tick に付く。
- BE の雲は、ストラクチャーに半径 3 と長い `Duration` を入れないと約 2 tick で消える。ランタイムは長く残る雲を置き、終わりと効果を Java の規則で数える。

## 三叉槍とシュルカーの弾

- 三叉槍の重力は Java が 1 tick に 0.05、BE が 0.1。差の 0.05 を毎 tick 戻す。
- シュルカーの弾は両版とも 0.04。
- 召喚した三叉槍は、Java でも BE でもプレイヤーに拾われなかった。

## 絵画

- Java は、コマンドの位置を含むブロックを基準に置く。NBT の `block_pos`・`TileX`・`Rotation` は効かない。
- `variant` がなければ `alban`、`facing` がなければ 0（南）になる。
- 壁のない絵画を、Java は約 210 tick 以内に落とす。BE はすぐに落とすので、ランタイムは召喚の失敗として返す。

## ボート

Java は木ごとに種類が分かれるが、BE の `summon` で出るのはオークの `boat`・`chest_boat` だけ。ほかの木は変換レポートに警告を出す。セレクタの `type=oak_boat` などは変えていない（#879）。

## `execute summon`

絵画・雲・三叉槍・ボートは、`execute summon` でも召喚した個体が実行者になる（`summon-structure` で照合）。`execute summon item` は、BE がスタックのない落下アイテムを持てないため失敗にする。
