# 進捗の撃破・被弾トリガーとアイテム成分の条件（#667）

Java 26.3（Fabric Carpet）と BDS 1.26.66.1 で測定した。根拠は [比較テスト](../../../packages/runtime-host/src/advancement-conditions.servers.test.ts)、[シナリオ定義](../../../packages/bridge/src/scenario/runtime-host/advancement-conditions.ts)、[Java の正解データ](../../../packages/runtime-host/src/advancement-conditions.java.json)。23 の進捗を 32 の試行それぞれで観測し、達成した進捗の組が Java と BDS ですべて一致した。

## Java の観測

- `player_killed_entity` は、最後の一撃がプレイヤーの攻撃でなくても達成する。プレイヤーが1回攻撃した牛は、60 tick 後に攻撃者なしのダメージ、別の Mob の攻撃、`/kill` のどれで死んでも、攻撃したプレイヤーの撃破になった。95 tick 後でも達成し、105 tick 後では達成しなかった。プレイヤーが攻撃していない牛では、どの死に方でも達成しなかった。
- このとき `killing_blow` は最後の一撃を指す。`source_entity` がプレイヤーの条件は、別の原因で死んだ場合には一致しない。
- 雪玉による 0 ダメージも撃破の手柄を残す。
- 矢では、`direct_entity` が矢、`source_entity` が射手になる。
- `entity_hurt_player` は攻撃者のいないダメージでも達成する。`source_entity` の条件があると達成しない。
- アイテム条件の `predicates.custom_model_data` は、成分があるかどうかだけを見る。`{strings:["1"]}` と書いても `strings:["2"]` のアイテムに一致した。Java 1.21.11 でも同じ（[predicates-legacy.servers.test.ts](../../../packages/bridge/src/scenario/predicates-legacy.servers.test.ts)）。`components.custom_model_data` は値の完全一致。
- `components.item_name` の `"Curry"` と `{text:"Curry"}` は同じとして扱われ、色の付いた同じ文字とは一致しない。
- `components.enchantment_glint_override` の `true` は、指定のないネザースターにも一致した（既定の成分に含まれるため）。既定で含む 7 ID は Java 26.3 の生成レポート `reports/minecraft/components/item/` から取った。

## BDS の観測

- 矢と雪玉の命中では、`entityHurt`・`entityDie` の after イベントの時点で投射物がすでに無効になっている。位置やタグを読むと例外になる。before イベントでは読めるため、そこで控えた値を使う。
- 雪玉の命中では、`damagingEntity` が投げたプレイヤーではなく雪玉自身になる。投げた人は before イベントで投射物の `owner` から得る。矢では `damagingEntity` が射手になる。
- `kill` コマンドによる死亡も `entityDie` を通知し、原因は `selfDestruct`、攻撃者はない。
- スタックの動的プロパティに保存した成分は、在庫変更・使用開始・使用完了の各イベントのスタックから読めた。
- `fireball`・`small_fireball`・`wither_skull` は Script API の `spawnEntity` で出せない（`is_summonable` が false）。これらによる撃破は比較していない。

## 配布マップ19本の受理数

自動で達成する基準 959 件のうち、ランタイムが評価できる数。616 ファイルを `readAdvancementDefinition` に通して数えた。評価できることは、マップの中でその基準が実際に達成されることを意味しない。

| トリガー | #667 の起票時 | #582 の後 | この変更の後 | 総数 |
| --- | ---: | ---: | ---: | ---: |
| `player_killed_entity` | 0 | 0 | 38 | 38 |
| `entity_hurt_player` | 0 | 0 | 34 | 35 |
| `inventory_changed` | 2 | 2 | 90 | 93 |
| `consume_item` | 0 | 0 | 24 | 24 |
| `using_item` | 1 | 7 | 29 | 40 |
| `tick` | — | 91 | 93 | 125 |
| 全体 | 476 | 677 | 885 | 959 |

残る 74 件の理由：

| 理由 | 件数 | 受け持ち |
| --- | ---: | --- |
| `type_specific` | 30 | #914 |
| `nbt=` の `XpLevel` | 13 | #492 |
| 未対応のトリガー（`used_totem` 3、`item_durability_changed` 2、`villager_trade` 2、`item_used_on_block`・`summoned_entity`・`any_block_use` 各1） | 10 | #897 |
| `nbt=` の `Inventory` | 4 | #893 |
| `time_check` | 4 | #914 |
| `team` | 3 | #914 |
| `value_check` | 2 | #914 |
| `slots`（プレイヤー条件） | 2 | #914 |
| `equipment` の `body` スロットと `enchantments` | 2 | #914 |
| `damage` の量・タグ（`entity_hurt_player` と `player_hurt_entity` 各1） | 2 | #897 |
| `effects` の `luck`（BE に相当の効果がない）と整数でない offset | 1 | #914 |
| `custom_name` | 1 | #895 |

## 検証範囲の限界

- 撃破の手柄が切れる正確な tick は 95 と 105 の間としか確かめていない。実装は 100 tick を境にしている（推定）。
- 成分を持つアイテムは、比較テストではランタイムの保存形式で直接作った。BE の動的プロパティは積み重ならないアイテムにしか付かず、`give`・`item replace` が `custom_model_data`・`item_name`・`enchantment_glint_override` を保存するのも積み重ならないアイテムだけ（#895）。このため、評価できる条件でも、対象が積み重なるアイテムなら達成しない（#966）。この制約は変換レポートに `DP_ADVANCEMENT_ITEM_COMPONENTS` として出す。その後 #981 で、[積み重なるアイテムにも保存](981-stackable-item-data-storage.md)するようにした。
- 条件の `item_name` は書式のない文字だけに対応する。Java 1.21.4 以前の JSON 文字列の形は未対応として出す。
- ダメージ量は、Java の軽減前後の値と BDS の `damage` の対応を測っていないため、未対応として出す。
