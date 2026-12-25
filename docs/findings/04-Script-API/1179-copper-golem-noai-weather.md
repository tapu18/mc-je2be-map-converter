# 銅ゴーレムの `NoAI`・`weather_state` を仮想 NBT で読み書きしたときの Java と BDS（#1179）

Java 26.3、BDS 1.26.70.3（Beta APIs 無効）、安定版 `@minecraft/server` 2.11.0 で 2026-12-21 に測った。BE の手段は [#1136 の実測](1136-copper-golem.md)を使う。

- **Java と BDS の照合**：シナリオ [`datapack/copper-golem-state`](../../../scenarios/datapack/copper-golem-state.json) と [Java の記録](../../../scenarios/datapack/copper-golem-state.java.json)。必須の観測 51 件がすべて一致した（3 回続けて通過）
- **再起動・保存個体・像**：[`copper-golem.servers.test.ts`](../../../packages/runtime-host/src/copper-golem.servers.test.ts)（3 回続けて通過）

## Java の値の読み方

| 書いた値 | `NoAI` | 書いた値 | `weather_state` |
| --- | --- | --- | --- |
| `true`・`1b`・`2` | 読むと `1b`。`data get` は 1 | `"exposed"`・`"weathered"`・`"oxidized"` | その値 |
| `0b`・`false`・`0.5d`・`256`・`"true"` | 命令は成功し、キーがなくなる | `"rusty"`・`2` | 命令は成功し、`"unaffected"` になる |
| `data remove` | キーがなくなる。ないときに消すと失敗する | `data remove` | 命令は成功し、`"unaffected"` になる |

- `NoAI` は立っているときだけ保存される。`unless data entity @s NoAI` は止めていない個体で成功する。
- `execute store result entity … NoAI byte 1` も書ける。
- 牛の `weather_state` を書くと命令は成功し、読むとキーがない。
- 同じ値をもう一度書くと失敗する（`NoAI` の `1b`、`weather_state` の `"weathered"`）。

## BDS で再現したこと

| 項目 | 結果 |
| --- | --- |
| 同じ tick の読み直し | 書いた直後の `weather_state` が Java と同じ値になる。`minecraft:oxidation_level` は次の tick まで古い値を返すので、ランタイムが 2 tick の間は書いた値を持つ |
| 止める・戻す | 関数の `@s` で止めた個体は、200 tick の間 0.05 ブロック以内にとどまった。`NoAI` を `false` にすると、600 tick 以内に止めた位置から離れた（600 tick 以上立ち止まる個体もある。[#1391](1391-copper-golem-idle-and-early-statue.md)）。`minecraft:movement` の速さは 0 から元の 0.2 に戻った |
| 召喚の `NoAI:1b` | 200 tick の間、召喚した位置から動かなかった |
| 保存個体の `NoAI:1b` | 変換で警告が出ず、BE でも止まっていた |
| 再起動 | 止めた個体は再起動の後も 600 tick 動かず、`NoAI` は `1b`、`weather_state` は書いた値のまま読めた。止めていない個体は歩いた |
| `oxidized` から戻す | 8 体を `oxidized` にして 1 tick 後に `weathered` へ戻すと、1,600 tick の間 1 体も像にならなかった。同じ tick に `oxidized` から `exposed` へ戻した 8 体も同じ。戻さなかった 8 体は全部が像になった。後の測定では、1 tick 後に戻した 363 体のうち 1 体が、戻すのと入れ違いに像になった（[#1391](1391-copper-golem-idle-and-early-statue.md)） |

`oxidized` から戻すとき、ランタイムはイベント `minecraft:restart_oxidation_timer` を起こす。このイベントは、像になる行動の成分グループを外し、酸化のタイマーを付け直す。イベントの名前は BDS に同梱のバニラのビヘイビアーパック（`vanilla_1.21.110` の `copper_golem`）で見つけ、効果は上の 16 体で確かめた。蝋を塗った個体には、どちらのイベントも起こさない（Java でも蝋を塗った個体は像にならないため。蝋を塗った個体での実測はない）。

## 測っていないこと

- 蝋を塗った個体の `weather_state` の書き込み
- 止めた個体の押し出し・落下・水流（#1136 と同じ）
- 実クライアントでの見た目
