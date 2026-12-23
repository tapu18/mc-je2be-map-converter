# 銅ゴーレム以外の mob の `NoAI` を `minecraft:movement` の 0 で止めたときの BDS（#1295）

Java 26.3、BDS 1.26.70.3（Beta APIs 無効）、安定版 `@minecraft/server` 2.11.0 で 2026-12-23 に測った。手段は銅ゴーレムと同じ（[#1179 の実測](1179-copper-golem-noai-weather.md)）で、`minecraft:movement` の現在値を 0 にし、`clearVelocity` する。

- **Java と BDS の照合**：シナリオ [`datapack/noai-mobs`](../../../scenarios/datapack/noai-mobs.json) と [Java の記録](../../../scenarios/datapack/noai-mobs.java.json)。猫と村人の保存個体・召喚・関数の `data` で止めた個体が 200 tick の間 0.05 ブロック以内にとどまること、再起動の後も同じこと、外すと再び歩くことを見る。必須の観測 28 件がすべて一致した（3 回続けて通過）。Java の記録は 3 回とも同じだった
- **種類ごと**：[`no-ai.servers.test.ts`](../../../packages/runtime-host/src/no-ai.servers.test.ts)（3 回続けて通過。下の表の数値はこの 3 回のもの）

## 止まる種類

`armadillo`・`cat`・`chicken`・`cow`・`fox`・`horse`・`pig`・`polar_bear`・`sheep`・`villager`・`wolf`（と `copper_golem`）。変換器はこの種類の `NoAI` を反映し、警告を出さない（core の `features/entity/no-ai.ts`）。

| 観測 | 結果 |
| --- | --- |
| 保存個体（Java のワールドで `NoAI:1b`）・ランタイムの `summon … {NoAI:1b}` | 200 tick の水平の移動は最大 0.002 ブロック（3 回 × 11 種類 × 2） |
| 効果（`effect give … speed 2 1`）を与えた個体（猫・村人・豚・狼） | 効果の開始と終了で BE は速さを既定値に戻し、そのままでは歩き出す（下記）。ランタイムが毎 tick 0 に戻すと、200 tick の移動は最大 0.002 ブロック、効果が切れた後の速さは 0 |
| 再起動の後 | 200 tick の移動は 0。`data get … NoAI` は 1 |
| `data merge {NoAI:0b}`・`data remove … NoAI` | 速さは既定値に戻り、600 tick の間に 22 体すべてが 1.6 ブロック以上歩いた（3 回とも） |
| `NoAI` のない同じ種類 | `NoAI` のない 1 体（200 tick）と解除した 2 体（600 tick）のうち、どの回も各種類で少なくとも 1 体が 1.6 ブロック以上動いた。`NoAI` のない 1 体は、回によって 200 tick の間ほとんど動かないことがあった（アルマジロ・馬・豚・村人・シロクマ・羊で各 1 回） |

### Java と違う点

- **向きを変える**：止めた個体も、200 tick の間に体の向きが最大 165〜180 度変わった。Java の `NoAI` の mob は向きを変えない
- **効果で速さが戻る**：効果の開始・終了で BE は `minecraft:movement` を既定値に戻す（`attributes.ts` の既存の注記と同じ）。ランタイムは、止めた個体を毎 tick と `effectAdd` のときに 0 に戻す。戻すまでの 1 tick の移動は、上の測定では 0.002 ブロック以内だった
- **解除したときの速さ**：銅ゴーレムでは止めた時点の速さに戻していたが、配置したパンダは、止めた後に既定値が 0.15 から 0.07 に変わった（4 回のうち 2 回。性格が後から決まると推定）ので、解除では既定値に戻す。`attribute` で変えた速さは `attributes.ts` が上から掛け直す

### 確かめていないこと（未確認）

- 獲物（鶏・ウサギなど）が近いときの猫・狐・狼の跳びかかり。跳ぶ動きが movement と別なら、止めた個体も動く
- 押し出し・落下・水流、プレイヤーとの取引・繁殖・飼いならしで成分グループが変わったとき（速さが戻るなら毎 tick の処理で 0 に戻るはずだが、測っていない）
- 狼・シロクマの近接攻撃（隣にいる相手を攻撃するか）
- Java の猫の `Sitting`（座った姿勢）。#1295 のコメントのとおり、保存済みの猫の座りは BE に移っていない
- 実クライアントでの見た目

## 止めない種類

警告（`ENTITY_STATE_UNSUPPORTED`・`DP_SUMMON_NBT`、関数の行は `DP_ENTITY_NBT`）を種類つきの理由で残す。ほかの手段は #1306、行商人のラマは #1305 で扱う。下は、同じテストで movement を直接 0 にしたときの 200 tick の水平の移動（3 回）。

| 種類 | 移動（ブロック） | 止めない理由 |
| --- | --- | --- |
| `bee`・`allay` | 2.6〜2.9 | 飛ぶ。movement の 0 では止まらない |
| `frog` | 1.0〜1.1 | 跳ねる。movement の 0 では止まらない |
| `enderman` | 0〜18.7 | 瞬間移動する |
| `wandering_trader` | 0〜1.5 | BE で配置すると連れのラマが 2 頭生まれ（3 回とも）、引き綱で引かれる。Java の保存個体にはラマがいない |
| `panda` | 4 回のうち 1 回、召喚した個体が 2.6 | 転がる（遊び好きの性格と推定）。別の 3 回は 0 |
| `camel`・`iron_golem` | 0 | `NoAI` のない個体も 200〜600 tick 歩かず、止まったことを確かめられない。アイアンゴーレムは敵対 mob を攻撃する |
| `rabbit`・`slime` | 0 | このテストでは動かなかったが、跳ねる動きが movement と別かは未確認 |
| `bat` | 0 | 空中で止まる。Java の `NoAI` のコウモリが落ちるかは未確認 |
| `goat`・`llama` | 0〜0.035 | 突進・唾吐きが残るかは未確認 |
| `zombie`・`evoker` | 0〜0.005 | 敵対 mob は攻撃・魔法が movement と別に残る可能性があり、未確認 |
