# データパックの非対応と既知の誤差

[記号と確度の読み方](README.md#読み方)を先に見る。表の部分は [`npm run docs:compatibility`](README.md#再生成) が作る。

## 変換する定義

`data/<名前空間>/` の下のディレクトリのうち、次だけを読む。

<!-- generated:pack-directories -->

- 変換する：`advancement`、`function`、`loot_table`、`predicate`、`recipe`、`structure`、タグは `tags/function`・`tags/entity_type`
- 変換しない（警告 `DP_OMITTED`）：`banner_pattern`、`block_transformer`、`cat_sound_variant`、`cat_variant`、`chat_type`、`chicken_sound_variant`、`chicken_variant`、`context_float_provider`、`context_int_provider`、`cow_sound_variant`、`cow_variant`、`damage_type`、`decorated_pot_pattern`、`dialog`、`dimension`、`dimension_type`、`enchantment`、`enchantment_provider`、`frog_variant`、`instrument`、`item_modifier`、`jukebox_song`、`painting_variant`、`pig_sound_variant`、`pig_variant`、`slot_source`、`sulfur_cube_archetype`、`test_environment`、`test_instance`、`timeline`、`trade_set`、`trial_spawner`、`trim_material`、`trim_pattern`、`villager_trade`、`wolf_sound_variant`、`wolf_variant`、`world_clock`、`worldgen/biome`、`worldgen/block_state_provider`、`worldgen/carver`、`worldgen/density_function`、`worldgen/feature`、`worldgen/flat_level_generator_preset`、`worldgen/material_condition`、`worldgen/material_rule`、`worldgen/multi_noise_biome_source_parameter_list`、`worldgen/noise`、`worldgen/noise_settings`、`worldgen/placed_feature`、`worldgen/processor_list`、`worldgen/structure`、`worldgen/structure_set`、`worldgen/template_pool`、`worldgen/world_preset`、`zombie_nautilus_variant`、上記以外のタグ

<!-- /generated -->

- `pack.mcmeta` のオーバーレイは読む。リソースを遮断する `filter.block` は警告 `DP_FILTER` に出る。
- 関数の中で受け付けない行は、その行だけが失敗し、後ろの行は続く。行ごとの対応は[コマンド](commands.md)にある。

## レシピ

定形（`crafting_shaped`）と不定形（`crafting_shapeless`）だけを変換する。1マスに複数の候補がある材料、対応するタグがない材料、空の容器が残る材料、ほかのレシピと重なる材料、`minecraft` 名前空間の定義は変換せず、警告 `DP_RECIPE_UNSUPPORTED` に理由を出す。詳しい範囲は[実測と変換での扱い](../findings/05-コマンドの意味の違い/1043-recipe-conversion.md#変換での扱い)にある。

結果のコンポーネント（`custom_data`、名前など）は、作業台か持ち物の 2×2 で作った品を持ち物に入れるか捨てたときに、ランタイムが付ける（注意 `DP_RECIPE_RESULT`）。クラフターで作った品には付かない。次のものは `DP_RECIPE_UNSUPPORTED` になる（[実測](../findings/05-コマンドの意味の違い/1640-recipe-result-components.md)）。

- BE の品に付けられないコンポーネントや、コンポーネントの除去（`!`）がある
- 同じ種類の材料から同じ品を作るレシピがほかにあり、配置や数だけが違う。材料・配置・品・個数がすべてバニラと同じなら変換し、BE では常にパックの結果になる

## 構造物

[`place template`](commands.md#place) から参照される、有効なデータパックの `structure/**/*.nbt`（旧版は `structures/**/*.nbt`）をビヘイビアーパックに同梱する。同じ ID のファイルは有効順で後のパックが優先する。座標・回転・反転と、integrity が 1 の場合の seed 指定を受け付ける。

データパックの参照先がない場合や、変換できないブロック状態・水没状態、ブロックエンティティの NBT、エンティティ、複数パレットがある場合は、その配置を見送り理由をレポートに出す。integrity が 1 未満の配置、`strict`、マクロからの配置は対象外。

ワールドの `generated/<名前空間>/structure/` と旧 `structures/` のテンプレートは、元の ID で同梱する。同じ ID は `structure/`、`structures/`、有効なデータパックの順に優先し、衝突を `WORLD_STRUCTURE_COLLISION` に記録する。テンプレート内の明示された空気は配置先を消し、未記録セルは配置先を保持する。水没ブロックは第一層を出力する。水、ブロックエンティティの NBT、エンティティ、対応表にないブロック状態は `WORLD_STRUCTURE_PARTIAL` に記録する。ただし LOAD ストラクチャーブロックだけが読み込む構造物のエンティティとブロックエンティティは、次の節のとおり復元する。変換できないファイルは `WORLD_STRUCTURE_SKIPPED` に記録する。

### LOAD ストラクチャーブロック

Java のワールドに保存された LOAD ストラクチャーブロックは、`name` の読み書き・条件と、赤石が入ったときの配置をランタイムで再現する（[実測](../findings/04-Script-API/1048-load-structure-blocks.md)）。読み込める構造物は、有効なデータパックと `generated/` のうち変換できたもの。

- 赤石を置く命令がランタイムで動く場合は、Java と同じくその命令の中で配置する。プレイヤーの操作や回路などランタイムの外の赤石と、壁のトーチでは、数 tick 遅れる。
- 赤石を置き得る命令を含むコマンドブロックのチェーンは、ランタイムで実行する。実行できなければ `LOAD_TRIGGER_UNSUPPORTED` に出す。
- 構造物の中の次の要素は、配置のたびに復元する（[実測](../findings/04-Script-API/1067-load-structure-contents.md)）。回転・反転に合わせて位置と向きを直す。
  - エンティティ: 保存個体の再配置と同じ種類と項目（`marker`・`interaction`・表示エンティティ・通常の個体）。`ignoreEntities` が 1 なら置かない。読み込むたびに新しい個体になる。
  - 容器: `Items`、`LootTable`、`lock`。データパックの表は配置のときに引き、バニラの表は BE が開けたときに引く。
  - 書見台の本と開いたページ、飾り壺の `item`。
  - 絵画: 位置・向き・絵柄・タグ（[実測](../findings/04-Script-API/1181-load-structure-paintings.md)）。
  - 額縁・光る額縁: BE ではブロックなので、構造物の中に向き・アイテム・アイテムの回転ごと入れる（[実測](../findings/04-Script-API/1196-load-structure-frames.md)）。アイテムは容器と同じく `give` の基準で名前・説明文・`custom_data` などを補う。`ignoreEntities` が 1 なら額縁のない構造物を、反転するならアイテムの回転を逆にした構造物を読み込む。1 ブロックに 2 個目以降の額縁は置けない（要対応）。`Invisible`・`Fixed`・`Invulnerable`・`Tags`・`CustomName` は BE の額縁にない（注意）。
  - レバー・看板などほかのブロックと同じ位置の額縁: ブロックを残し、中のアイテムを表示エンティティの薄い板で見せる（[実測](../findings/04-Script-API/1203-frames-sharing-blocks.md)）。位置とタグは Java の額縁と同じで、`kill @e[tag=…]` で消える。描けるのは表示エンティティのモデルがあるアイテムだけで、ほかのアイテムと空の額縁は置けない（要対応）。枠は出ず、`type=item_frame` では選べない。
- 復元しない要素は `LOAD_CONTENTS_UNSUPPORTED`、見た目や細部が変わる要素は `LOAD_CONTENTS_APPROXIMATED` に、構造物ごとに出す。看板の文字、大きなチェストの中身は復元しない。
- 配置先のチャンクが読み込まれていなければ、エンティティと容器の中身は読み込まれた後に復元する。待つ間に再起動しても失わない。
- 変換できない構造物やワールドにない名前は `LOAD_TEMPLATE_UNAVAILABLE`、`integrity` が 1 未満のブロックは `LOAD_BLOCK_UNSUPPORTED` に出す。
- コマンドで新しく置いた LOAD ブロックと、SAVE・CORNER・DATA は対象外。

## ルートテーブルを持つ保存済みの容器

Java で一度も開けていない容器は、中身の代わりにルートテーブルの名前を持つ（[実測](../findings/04-Script-API/1132-saved-container-loot.md)）。

| 容器 | 表 | 変換後 |
| --- | --- | --- |
| 飾り壺以外 | データパックの表 | チャンクが初めて読み込まれた時に、ランタイムが表を評価して 1 回だけ入れる |
| 飾り壺 | データパックの表 | 条件のない 1 回だけの抽選なら、BE のルートテーブルに書き出す。名前・説明・個数のほかのデータ（`custom_data` など）は失われる |
| すべて | BE にもあるバニラの表 | BE の同名の表を BE が引く |
| すべて | どちらにもない表 | 空になる |

- 中身を作る時が Java より早い。開けたプレイヤー・スコア・時刻・周囲のブロックを見る条件は、結果が違うことがある。
- 大きなチェストの片側が持つデータパックの表は入れられず、空になる。
- `LootTableSeed` は使わない。
- 再現できない表と、Java と違う中身になり得る表は、容器ごとに `ITEM_CONTAINER_LOOT_TABLE` で警告する。

## マクロ

マクロ行（`$…`）は、値を入れる前にコマンドの形を決めておく必要がある。

| 書き方 | 扱い | 警告コード |
| --- | --- | --- |
| 値が引数 1 個の中に収まる | 使える | — |
| 同じ行に座標全体の穴と単一値・SNBT 内の穴がある、または `~$(x)` のように座標の一部が穴になっている | 各引数を読み切れる値なら使える | — |
| 値によってコマンド名やサブコマンドが変わる（例：`$execute $(mode) …`） | 動かない | `DP_MACRO_SHAPE` |
| 値が引数の区切りをまたぐ（例：`$setblock $(pos) stone` に `1 2 3` を渡す） | 動かない | `DP_MACRO_BOUNDARY` |
| 値がブロック・アイテム・エンティティの種類・効果など、BE の ID への対応付けが必要な引数に入る（`recipe` のレシピは除く） | 動かない | `DP_MACRO_ARGUMENT_TYPE` |
| `summon falling_block` の `BlockState` を決め得る場所に入る（値そのもの、NBT 全体、キー名） | 砂以外のブロックで動かない | `DP_MACRO_ARGUMENT_TYPE` |
| 固定アイテム ID の `clear` にある単一の `custom_data~{…}` で、トップレベルの値全体またはその引用符内に穴がある | 使える。[BE のアイテムデータ保持の制限](items-and-text.md#アイテムのコンポーネント)が適用される | — |
| `function … with storage` | 使える | — |
| `function … with entity` | [読み取れる NBT](entities.md#data-と-nbt-の条件)のパスだけ | `DP_ENTITY_NBT` |
| `function … with block` | [容器の `Items` と飾り壺の `item`](commands.md#容器の中身)の中の 1 つの複合値を選ぶパスだけ | `DP_BLOCK_NBT` |

マクロ行の中の受け付けないコマンド・`execute`・エンティティ NBT は、穴の値によらず確実に失敗するものだけを、通常の行と同じコードで警告する。値によっては動く行（例：`$data modify entity @s $(path) set value 1`）には警告が出ず、BE で失敗したときにコンテンツログへ出る。

### 実際の作品での件数

[許諾を得た作品](../world-permissions.md) 3 本のマクロ行 95 行は、すべて「使える」形だった（2026-12-26、[実測](../findings/33-マクロを使う仕掛けのランタイム照合-374/1630-macro-lines.md)）。上の表の「動かない」3 つのコード（`DP_MACRO_*`）に当たる行は 0 行。変換の警告が出たのは `recipe` の 4 行で、マクロのためではなく、指しているレシピを当時は変換できなかったため（#1640 で変換するようにした）。3 本だけの件数で、ほかの作品での割合を示すものではない。

| 形（穴の位置） | 行数 | 警告の出た行 | Java 1.20.4・1.20.5・26.3 との照合 |
| --- | ---: | ---: | --- |
| `execute` の段に穴 → `function` | 31 | 0 | 一致 |
| `data modify storage` | 28 | 0 | 一致 |
| `data modify entity` | 15 | 0 | 作品にある形は一致。穴がパスのときは下の表 |
| `setblock`（座標に穴） | 10 | 0 | 一致 |
| `tp`・`kill`（セレクタの `nbt=` に穴） | 6 | 0 | 一致 |
| `recipe` | 4 | 4 | tick をまたげば一致（変換できたレシピ）。同じ tick では下の表 |
| `experience` | 1 | 0 | 一致 |

警告が出ず、値や順序によって Java と違う結果になることを確かめたもの：

| 書き方 | Java | BE |
| --- | --- | --- |
| `$data modify entity @s $(path) set value …` で、パスが Java にも BE にもない名前（例：`Foo.bar`） | 成功を返すが、値は残らない | 失敗する（#492） |
| 同じ行で、`marker` の `data` 全体を複合でない値にする | 成功し、`data` が空になる | 失敗し、`data` が残る（#492） |
| `$recipe give …` と `$recipe take …` で、同じレシピを同じ tick に続けて変える | 後の行が、先の行の後の状態を見る | 後の行が、先の行の前の状態を見る。`give` の直後の `take` は効かない（#1687） |

座標の穴に読めない値（`20.5`、`^1` など）が入ると、Java も BE も関数ごと動かない。世界の外の高さや、範囲外の添字は、両方ともその行だけが失敗する。

動的なアイテム ID は実行時の ID 対応付けが必要になる。述語やキーを書き換える穴とあわせて `DP_MACRO_ARGUMENT_TYPE` で理由を報告する。構文の正しいマクロを型紙にできない場合、関数を同梱し、該当行は元の行番号で失敗を記録して後続行へ進む。対応する型紙でも、値が `custom_data` の値の境界を越えると、関数の各行を実行する前の展開で失敗する。

照合した範囲は[マクロの実測](../findings/33-マクロを使う仕掛けのランタイム照合-374/01-マクロを使う仕掛けのランタイム照合-374.md)、配布マップでの書き方の調査は[型紙化の調査](../research/macro-template-coverage.md)にある。

## 進捗

基準、達成の条件（`requirements`）、報酬の関数、`advancement` コマンド、セレクタの `advancements=` は使える（[実測](../findings/05-コマンドの意味の違い/412-manual-advancements.md)）。

関数の途中のコマンド（`give`・`clear`・`item replace`・`loot replace`・`damage`・`kill`）が進捗を達成すると、Java と同じく、次の行より前に報酬の関数が動く。`loot give` では、Java と同じく、その tick の `tick` 関数と予約した関数の後に動く（[実測](../findings/04-Script-API/1239-command-rewards.md)）。BE のコマンドのまま残るコマンドブロックの `give` などでは、報酬は同じ tick の関数の後に動く。

<!-- generated:advancement-triggers -->

| 自動で達成するトリガー | 差・制限 |
| --- | --- |
| `tick` | — |
| `using_item` | 使い始めた次の tick から評価する。弓の使用は実測できていない |
| `inventory_changed` | 装備だけの変更では達成しない。位置などのプレイヤー条件は、変更の後で処理するときに調べる |
| `location` | 20 tick ごとの検査。何 tick 目に検査するかは Java と比べていない |
| `consume_item` | バニラで食べられる・飲めるアイテムだけ。`consumable` を付けたアイテムは達成しない |
| `player_interacted_with_entity` | 実クライアントの右クリックでの確認は未実施（#421） |
| `player_hurt_entity` | ダメージの条件（`damage`）は未対応 |
| `player_killed_entity` | `killing_blow` は `source_entity`・`direct_entity` だけ。火の玉・ウィザーの頭蓋による撃破は比べていない |
| `entity_hurt_player` | `damage` は攻撃者の条件だけ。ダメージの量・種類のタグは未対応 |
| `used_totem` | 両手に持つと、Java は利き手、BE はオフハンドのトーテムを使う |
| `item_durability_changed` | 利き手の道具を自分の操作で使ったときだけ。防具とオフハンドの消耗では達成しない |
| `item_used_on_block` | `location` は `match_tool` と、対応する `predicate` の条件だけ。クリエイティブで素手でも反応するブロックに使うと `default_block_use` になる |
| `default_block_use` | `location` は対応する `predicate` の条件だけ。素手の操作は実測できていない |
| `any_block_use` | `item_used_on_block` と `default_block_use` のどちらかに当たる操作。Java の記録とは比べていない |
| `recipe_crafted` | 作業台と持ち物の 2×2 で作る、定形・不定形のレシピだけ（変換できたもの）。かまど・鍛冶台・石切台などと、材料の個数の条件は未対応。達成は作った次の tick |

自動では達成しないトリガー（`advancement grant` による付与は使える）：`allay_drop_item_on_block`、`avoid_vibration`、`bee_nest_destroyed`、`bred_animals`、`brewed_potion`、`changed_dimension`、`channeled_lightning`、`construct_beacon`、`crafter_recipe_crafted`、`cured_zombie_villager`、`effects_changed`、`enchanted_item`、`enter_block`、`entity_killed_player`、`fall_after_explosion`、`fall_from_height`、`filled_bucket`、`fishing_rod_hooked`、`hero_of_the_village`、`kill_mob_near_sculk_catalyst`、`killed_by_arrow`、`levitation`、`lightning_strike`、`nether_travel`、`placed_block`、`player_generates_container_loot`、`player_sheared_equipment`、`recipe_unlocked`、`ride_entity_in_lava`、`shot_crossbow`、`slept_in_bed`、`slide_down_block`、`spear_mobs`、`started_riding`、`summoned_entity`、`tame_animal`、`target_hit`、`thrown_item_picked_up_by_entity`、`thrown_item_picked_up_by_player`、`used_ender_eye`、`villager_trade`、`voluntary_exile`

<!-- /generated -->

- 報酬のうち経験値・レシピ・ルートテーブルは移らない。画面の通知と進捗の一覧も出ない。
- 受け付けない条件を持つ基準は自動で達成しない（警告 `DP_ADVANCEMENT_TRIGGER`）。同じ進捗のほかの基準は動く。
- アイテムの条件は、ランタイムがデータを保存できたアイテムだけが満たす。変換前から容器・書見台・額縁に入っていたアイテムのデータは移る（警告 `DP_ADVANCEMENT_ITEM_COMPONENTS`。移せなかったものは `ITEM_CUSTOM_DATA_LOST`）。
- 撃破の手柄が続く時間は 100 tick とみなす。Java の境は 95〜105 tick の間としか確かめていない（推定）。
- 根拠：[自動達成](../findings/04-Script-API/413-advancement-evaluation.md)、[消費](../findings/04-Script-API/666-consume-item.md)、[撃破・被弾とアイテムの条件](../findings/04-Script-API/667-combat-triggers-and-item-components.md)、[トーテム・耐久・ブロック使用](../findings/04-Script-API/897-totem-durability-and-block-use.md)、[クラフト](../findings/04-Script-API/1633-recipe-crafted.md)。達成しないトリガーの見込みは[突き合わせの表](../research/advancement-triggers.md)

## predicate

`execute if predicate`・セレクタの `predicate=`・進捗の条件で使う。受け付けない条件を含む `predicate` は評価が失敗する。`inverted` や `unless` で囲んでも成立しない（警告 `DP_PREDICATE_UNSUPPORTED`）。

### 条件の種類

<!-- generated:predicate-conditions -->

| 評価する条件 | 制限 |
| --- | --- |
| `all_of` | 入れ子の条件がすべて対応しているとき |
| `any_of` | 同上 |
| `inverted` | 同上 |
| `reference` | 参照先が対応しているとき。26.3 では ID の文字列で書く |
| `random_chance` | 確率は定数だけ。Java の乱数列は再現しない |
| `location_check` | 対応する項目は下の表 |
| `entity_scores` | 対象は `this` だけ。上下限は整数か、`this`・固定名のスコア |
| `entity_properties` | 対象は `this` だけ。対応する項目は下の表 |
| `int_value_check` | 26.2 までは `value_check`。値と上下限は整数か、`this`・固定名のスコア |
| `time_check` | 時計はオーバーワールドだけ。`period` なしの値は BE の日数から数える |

評価しない条件：`damage_source_properties`、`enchantment_active_check`、`environment_attribute_check`、`float_value_check`、`killed_by_player`、`match_block`、`match_tool`、`random_chance_with_enchanted_bonus`、`survives_explosion`、`table_bonus`、`weather_check`

<!-- /generated -->

### エンティティの条件

<!-- generated:predicate-entity -->

| `entity_properties` の項目 | 制限 |
| --- | --- |
| `distance` |  |
| `effects` | 強さと残り時間だけ。`ambient`・`visible` と、BE にない効果は未対応 |
| `entity_type` | 種類のタグ（`#…`）も使える |
| `equipment` | `body`・`saddle` は未対応。防具立て・ゾンビ・スケルトン・ピグリン・村人・銅ゴーレム以外の Mob の装備は読めないことがある |
| `flags` | `is_on_ground`・`is_on_fire`・`is_sneaking`・`is_sprinting`・`is_swimming`・`is_baby`。`is_flying`・`is_fall_flying`・`is_in_water` は未対応 |
| `location` | `location_check` と同じ項目だけ |
| `nbt` | `Tags`、セレクタの `nbt=` で使えるキー、種類を `text_display` に決めたときの `text` だけ。1.20.4 以前の `tag` は独自のキー・`CustomModelData`・`display.Name` だけ |
| `passenger` | どれかの乗客の条件。対応する項目はこの表と同じ |
| `slots` | `container`・`hotbar`・`inventory`・`weapon`・`armor`（頭から足）・`player.cursor` |
| `type_specific/player` | `gamemode`・`level`・`looking_at` だけ |
| `vehicle` | 乗っているエンティティの条件。対応する項目はこの表と同じ |

未対応の項目：`components`、`entity_tags`、`movement`、`movement_affected_by`、`periodic_tick`、`predicates`、`stepping_on`、`targeted_entity`、`team`、`type_specific/cube_mob`、`type_specific/fishing_hook`、`type_specific/lightning`、`type_specific/raider`、`type_specific/sheep`

<!-- /generated -->

### 位置の条件

<!-- generated:predicate-location -->

| `location_check` の項目 | 判定 | 制限 |
| --- | --- | --- |
| `position` | ○ |  |
| `dimension` | ○ |  |
| `block` | ○ | ID と状態の完全一致だけ。タグ・NBT・状態の範囲は未対応 |
| `biomes` | × |  |
| `light` | × |  |
| `fluid` | ○ | 水と溶岩（流れも区別する）・`minecraft:empty` と、水・溶岩のタグだけ |
| `structures` | × |  |
| `smokey` | × |  |
| `can_see_sky` | × |  |

<!-- /generated -->

### アイテムの条件

`equipment` と進捗のアイテムの条件で使う。

<!-- generated:predicate-item -->

| アイテムの条件 | 判定 | 制限 |
| --- | --- | --- |
| `items` | ○ | アイテムのタグは未対応 |
| `count` | ○ |  |
| `components`：`custom_data` | ○ | 完全一致。JSON の数値は型がわからないため未対応 |
| `components`：`custom_model_data` | ○ |  |
| `components`：`item_name` | ○ | 書式のない文字だけ |
| `components`：`enchantment_glint_override` | ○ |  |
| `components`：`custom_name` | ○ | 静的な文字だけ。BE で同じ見た目の名前は同じとみなす |
| `components`：`enchantments` | × |  |
| `predicates`：`custom_data` | ○ | 部分一致 |
| `predicates`：`damage` | ○ | 受けた損傷（`damage`）だけ |
| `predicates`：`custom_model_data` | ○ | あるかどうかだけ（Java と同じ） |
| `predicates`：`enchantments` | × |  |

<!-- /generated -->

- Java と比べたのは、確率 0 と 1、フラグがすべて偽の場合など、シナリオに入れた値だけ。ほかの確率の分布やフラグが真の場合は未確認。
- 根拠：[主要条件](../findings/59-predicate-414/README.md)、[装備・効果・スコア](../findings/59-predicate-414/582-equipment-effects-scores.md)
