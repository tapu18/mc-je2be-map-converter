# 自動で達成しないトリガーと Script API の突き合わせ（#1633）

調査の時点で自動達成しなかった 43 種類の内訳は、**通知がある 11、代替できる 30、手段がない 2**。このうち `recipe_crafted` は、この調査で「代替できる」方法により実装した（[実測](../findings/04-Script-API/1633-recipe-crafted.md)）。残りは 42 種類。

| 分類 | 意味 |
| --- | --- |
| 通知がある | 行為そのものとプレイヤーが、1つの通知から分かる |
| 代替できる | 毎 tick の観測か、別の通知の組み合わせから推し量れる |
| 手段がない | 行為を表す通知も、読み取れる値もない |

## 確度

- 通知と読み取りの名前・項目は、固定版 `@minecraft/server` 2.11.0 の `index.d.ts` で確かめた。
- **分類と、再現できる条件の範囲は推定。** `recipe_crafted` のほかは BDS で動かしていない。実装する Issue で、Java の記録と比べて確かめる。
- Java の条件の名前は、26.3 の `server.jar` のクラスの項目名から読んだ（未確認。JSON での書き方は実装のときに確かめる）。
- 件数は[互換性台帳](../compatibility-ledger.md)の進捗の定義の数。`villager_trade` が 2 件、`summoned_entity` が 1 件で、ほかの 41 種類は 0 件。許諾作品では `recipe_crafted` が 9 件ある。

プレイヤー条件（`player`）は全種類にあり、対応する範囲は[実装済みのトリガーと同じ](../compatibility/datapacks.md)。表では省く。

## 通知がある（11）

| トリガー | 使う通知 | 再現できる見込みの条件 | できない・足りない条件 |
| --- | --- | --- | --- |
| `bee_nest_destroyed` | `playerBreakBlock`（壊す前のブロックと道具） | `block`、`state`、`item` | 中のハチの数 |
| `changed_dimension` | `playerDimensionChange` | `from`、`to`（通常の3つ） | 独自ディメンション |
| `effects_changed` | `effectAdd` | `effects` の種類・強さ・時間 | `source`、`ambient`・`visible`。効果が消えたときは通知がなく、観測が要る |
| `entity_killed_player` | `entityDie`（死んだのがプレイヤー） | `entity`、`killing_blow` の攻撃者 | `killing_blow` のタグ |
| `killed_by_arrow` | `entityDie` の `damagingProjectile` | `victims`、`unique_entity_types`（同じ矢の撃破をまとめる） | `fired_from_weapon` は、撃ったときの手持ちを覚える必要がある |
| `nether_travel` | `playerDimensionChange` の `fromLocation`・`toLocation` | `start_position`、`distance`（入った位置を覚える） | — |
| `placed_block` | `playerPlaceBlock` | 置いた位置のブロックの条件 | `match_tool`。通知に使ったアイテムがなく、手持ちから推し量る |
| `tame_animal` | `entityTamed` | `entity` | — |
| `target_hit` | `targetBlockHit` | `signal_strength` | `projectile` は `projectileHitBlock` と合わせる |
| `thrown_item_picked_up_by_entity` | `entityItemPickup` | `item`、`entity` | 投げた人は `entityItemDrop` で覚える |
| `thrown_item_picked_up_by_player` | `entityItemPickup` | `item` | 投げた相手は `entityItemDrop` で覚える |

## 代替できる（30）

| トリガー | 方法 | 再現できる見込みの条件 | できない・足りない条件 |
| --- | --- | --- | --- |
| `allay_drop_item_on_block` | アレイの `entityItemDrop` と近くの音符ブロック。渡した人は `playerInteractWithEntity` で覚える | 位置、アイテム | 覚える前から懐いているアレイの相手 |
| `bred_animals` | `entitySpawn`（原因 `Born`）と、直前の餌やりの `playerInteractWithEntity` | `child`、`parent`、`partner` | 親が近くに複数いるときの区別 |
| `brewed_potion` | 醸造台の `blockContainerOpened` の間の持ち物の変化 | `potion` | 自分で入れたポーションとの区別 |
| `channeled_lightning` | トライデントの `projectileHitEntity` と、同じ場所の雷の `entitySpawn` | `victims` | 自然の雷との区別 |
| `construct_beacon` | ビーコンの周りのブロックを数える | `level` | 達成の時刻（Java の検査の周期） |
| `crafter_recipe_crafted` | 近くのクラフターの中身と向きの先の変化 | `recipes`（定形・不定形） | 中身を読む負荷。出力先がホッパーのとき |
| `cured_zombie_villager` | `entitySpawn`（原因 `Transformed`）と、金のリンゴを使った人の記憶 | `villager` | `zombie`（変わった後は読めない） |
| `enchanted_item` | エンチャント台の `blockContainerOpened` の間の、持ち物とレベルの変化 | `item`、`levels` | — |
| `enter_block` | 体の位置のブロックを毎 tick 読む | `block`、`state` | 1 tick の間に通り抜けたブロック |
| `fall_after_explosion` | `explosion` と、その後の位置の観測 | `start_position`、`distance` | `cause`（風の弾などで原因が取れない場合） |
| `fall_from_height` | `fallDistance` と位置の観測 | `start_position`、`distance` | — |
| `filled_bucket` | バケツを使った tick の持ち物の変化 | `item` | — |
| `fishing_rod_hooked` | 釣り竿の `itemUse` と、浮きの近くの `entitySpawn` | `rod`、`item` | `entity`（引っかけた相手） |
| `hero_of_the_village` | 村の英雄の効果の `effectAdd` | — | コマンドで付けた効果との区別 |
| `kill_mob_near_sculk_catalyst` | `entityDie` と、近くのスカルクカタリストの検索 | `entity`、`killing_blow` の攻撃者 | — |
| `levitation` | 浮遊の効果の間の位置を毎 tick 読む | `distance`、`duration` | — |
| `lightning_strike` | 雷の `entitySpawn` と、近くのプレイヤー | `lightning`、`bystander` | 起こした火の数 |
| `player_generates_container_loot` | ルートテーブル付きの容器は、ランタイムが中身を入れる。そのときに達成する | `loot_table` | BE の構造物が元から持つ容器 |
| `player_sheared_equipment` | ハサミの `playerInteractWithEntity` と、相手の装備の変化 | `item`、`entity` | 装備を読めない Mob |
| `recipe_crafted` | **実装済み**。画面を開いている間の持ち物とカーソルの変化 | `recipes`・`recipe_id`、`ingredients` | 材料の個数、かまどなど格子以外のレシピ |
| `ride_entity_in_lava` | 乗り物と、足元の溶岩を毎 tick 読む | `start_position`、`distance` | — |
| `shot_crossbow` | クロスボウの `itemUse` と、同じ tick の矢の `entitySpawn` | `item` | — |
| `slept_in_bed` | `isSleeping` の変化 | 位置 | — |
| `slide_down_block` | 隣のハチミツブロックと落ちる速さを毎 tick 読む | `block`、`state` | — |
| `spear_mobs` | 槍を持ったプレイヤーの `entityHurt` を、突撃ごとにまとめる | `count` | 突撃の区切り |
| `started_riding` | 乗っている相手の変化を毎 tick 読む | 位置 | — |
| `summoned_entity` | ゴーレム・ウィザーなどの `entitySpawn` と、近くのプレイヤー | `entity` | コマンドで出したものとの区別 |
| `used_ender_eye` | エンダーアイの `itemUse` と `entitySpawn` | — | `distance`（要塞の位置を読めない） |
| `villager_trade` | 村人の `playerInteractWithEntity` の後の持ち物とカーソルの変化。`recipe_crafted` と同じ見分け方 | `item`、`villager` | 取引の中身は読めない |
| `voluntary_exile` | `entityDie` と、襲撃隊長の部品 | — | 死んだ後に部品を読めるか |

## 手段がない（2）

| トリガー | 理由 |
| --- | --- |
| `avoid_vibration` | スカルクセンサーが振動を無視したことを表す通知も状態もない |
| `recipe_unlocked` | 覚えたレシピを読む API がない。ランタイムが実行した `recipe give` だけは分かる |
