# エンティティと NBT の非対応と既知の誤差

[記号と確度の読み方](README.md#読み方)を先に見る。表の部分は [`npm run docs:compatibility`](README.md#再生成) が作る。

## 種類

<!-- generated:entity-types -->

| 扱い | 種類 |
| --- | --- |
| 専用の代替エンティティで召喚・再配置する | `block_display`、`interaction`、`item_display`、`mannequin`、`marker`、`text_display` |
| BE の `summon` は拒むが、ランタイムが別の方法で召喚する（[制限](#ランタイムが別の方法で召喚する種類)）。保存済みの個体は再配置しない | `area_effect_cloud`、`falling_block`、`fireball`、`glow_item_frame`、`item`、`item_frame`、`painting`、`shulker_bullet`、`trident` |
| オークのボートとして召喚する（オーク以外は警告あり）。セレクタの `type=` には使えず、保存済みの個体は再配置しない | `acacia_boat`、`acacia_chest_boat`、`bamboo_chest_raft`、`bamboo_raft`、`birch_boat`、`birch_chest_boat`、`cherry_boat`、`cherry_chest_boat`、`dark_oak_boat`、`dark_oak_chest_boat`、`jungle_boat`、`jungle_chest_boat`、`mangrove_boat`、`mangrove_chest_boat`、`oak_boat`、`oak_chest_boat`、`pale_oak_boat`、`pale_oak_chest_boat`、`poplar_boat`、`poplar_chest_boat`、`spruce_boat`、`spruce_chest_boat` |
| BE に種類はあるが、`summon` で召喚できない | `breeze_wind_charge`、`dragon_fireball`、`ender_pearl`、`eye_of_ender`、`fishing_bobber`、`lingering_potion`、`llama_spit`、`ominous_item_spawner`、`player`、`small_fireball`、`wither_skull` |
| BE に対応する種類がない（セレクタの `type=` にも使えない） | `furnace_minecart`、`giant`、`illusioner`、`spawner_minecart`、`spectral_arrow` |
| 召喚できる | 上記以外 |

<!-- /generated -->

保存済みの額縁と絵画は、地形変換器がブロックなどに変える（[額縁と絵画](../findings/03-地形変換器-Chunker-1-21-0-Java-26-3-BE-1-26-60-形式/637-額縁と絵画.md)）。

保存済みの額縁のうち、タグ・名前・スコアのどれかを持つものには、初回読み込み時に選択用のエンティティを付ける（[実測](../findings/04-Script-API/1416-saved-frames.md)）。できることは[召喚した額縁](#ランタイムが別の方法で召喚する種類)と同じ。

- タグ・名前・スコア・UUID・向き・中のアイテムのデータを引き継ぐ。UUID は `data get … UUID` で読めるが、コマンドの対象には使えない。
- `tag=` のない `type=item_frame`・`type=glow_item_frame` のセレクタが関数・看板・コマンドブロックにあれば、すべての保存済みの額縁に付ける。
- タグ・名前・スコアのない額縁を、`type=` を書かないセレクタ（`@e[distance=..3]` など）や種別タグ（`type=#…`）だけで選ぶ作品では、その額縁は選ばれない。警告は出ない。
- 1 ブロックに複数の額縁か、レバーなどと同じブロックにある額縁は、選べるが見えないことがある。

## ランタイムが別の方法で召喚する種類

`summon` のときだけの扱い。根拠は実測（[落下アイテムなど](../findings/05-コマンドの意味の違い/964-summon-types.md)、[落下ブロックと火の玉](../findings/05-コマンドの意味の違い/1212-falling-block-fireball.md)、[額縁](../findings/04-Script-API/1222-summoned-frames.md)）。

| 種類 | 反映するもの | 再現しないもの・差 |
| --- | --- | --- |
| `item` | `Item`・`Motion`・`NoGravity`・`PickupDelay`・`Age`・`Owner`・`Thrower` | BE で表せないコンポーネントは省く（警告あり）。壊せる・置けるブロックを省いたときは要対応（`CMD_SUMMON_ITEM_ADVENTURE`・`DP_SUMMON_ITEM_ADVENTURE`）。1.20.4 以前の `tag` は[下の表](#召喚するアイテムの旧形式の-tag) |
| `painting` | `variant`・`facing` | 独自の絵柄は失敗する。壁のない位置では失敗する（Java はしばらく残ってから落ちる） |
| `area_effect_cloud` | `Duration`・`WaitTime`・`Age`・`Radius`・`custom_effects` など | 雲の見た目の大きさと色は変わらない。`potion_contents.potion` の効果は付かない |
| `trident`・`shulker_bullet` | `Motion`・`NoGravity` | 三叉槍の `item` と、シュルカーの弾の `Target` は反映しない |
| `falling_block` | `BlockState`・`Motion`・`NoGravity`・`HurtEntities`・`FallHurtAmount`・`FallHurtMax` | `DropItem`・`CancelDrop`・`TileEntityData` は反映しない。金床は着地で欠けない。マクロ行は、`BlockState` が固定なら座標やほかのキーを値で埋めても使える（[実測](../findings/33-マクロを使う仕掛けのランタイム照合-374/1584-macro-falling-block.md)）。`BlockState` を値で埋める行（NBT 全体やキー名を埋める行を含む）は砂以外のブロックで失敗し、`DP_MACRO_ARGUMENT_TYPE` で警告する。BE に対応するブロックがない行は失敗する |
| `fireball` | 位置・タグ・`Motion` | 動く火の玉は加速しない（警告あり）。BE の定義を召喚できる写しに置き換える |
| `item_frame`・`glow_item_frame` | `Facing`・`Item`・`ItemRotation`・タグ。`type=`・`nbt={Item:{…}}` での選択、`if items entity … contents`、`data` での `Item` の読み取りと[書き換え](#額縁の中身) | `Fixed`・`Invulnerable`・`Invisible`・`ItemDropChance` は反映しない（警告あり）。プレイヤーが置いた額縁は選べない（`tag=` のない `type=` のセレクタに警告 `CHAIN_FRAME_SELECTOR`・`DP_FRAME_SELECTOR`） |

### 召喚するアイテムの旧形式の `tag`

1.20.4 以前のワールド・パックの `summon` で、`item`・`item_frame`・`glow_item_frame` の `Item` に書く `Count` と `tag` は、Java 1.20.5 と同じ形に直す（[実測](../findings/09-コマンドの文法-Java-26-3/1606-summoned-item-tags.md)）。直した後の扱いは [`give` のコンポーネント](items-and-text.md#アイテムのコンポーネント)と同じ。

| `tag` のキー | 直した後 |
| --- | --- |
| `CanDestroy`・`CanPlaceOn` | `can_break`・`can_place_on`。ブロックの ID だけの指定が BE で働く。ブロックタグ・状態・NBT を含むと、その一覧の全部を省く（要対応） |
| `display.Name`・`display.Lore` | `custom_name`・`lore` |
| `Unbreakable`・`Damage`・`CustomModelData` | `unbreakable`・`damage`・`custom_model_data` |
| `Enchantments`・`StoredEnchantments` | `enchantments`・`stored_enchantments`。`[{}]` は光るだけ |
| `written_book` の `title`・`author`・`pages` など | `written_book_content`。`title` か `author` のない本は、Java と同じくページを出さない |
| `display.color`・`HideFlags` | 色と、ツールチップの非表示。BE では見た目が変わらない |
| 独自のキー | `custom_data` |
| ほかのバニラのキー（`AttributeModifiers`・`SkullOwner`・`Potion` など） | 省く（注意） |

- `Count` がないか 0 以下なら、Java と同じく落下アイテムは現れず、額縁は空になる。

## 召喚と保存エンティティの初期状態

`summon` の NBT と、保存済みエンティティの再配置で反映する値。代替エンティティ（`marker` など）は[下の節](#代替エンティティの近似)を見る。

<!-- generated:entity-initial -->

| NBT のキー | 判定 | 扱い |
| --- | --- | --- |
| `Tags`、`Rotation` | ○ | そのまま反映する |
| `PersistenceRequired` | ○ | 生成時に渡す。後から `data` で変える操作は未対応 |
| `Invisible`、`NoGravity` | △ | 防具立てだけ反映する。`NoGravity` は[落下アイテムなど](#ランタイムが別の方法で召喚する種類)の召喚にも使える |
| `Health` | △ | BE の体力の範囲に収める。最大体力が Java と違う種類では割合が変わる |
| `NoAI` | △ | 歩くモブの一部（`armadillo`・`cat`・`chicken`・`copper_golem`・`cow`・`fox`・`horse`・`pig`・`polar_bear`・`sheep`・`villager`・`wolf`）だけ反映する。ほかの種類では省く（警告あり） |
| `CustomName` | △ | 固定の文字だけ。翻訳・スコア・セレクタを含む名前は省く |
| `Age`、`IsBaby` | ○ | 幼体・成体を合わせる。`Age` は幼体を持つ種類、`IsBaby` はゾンビの仲間とピグリン・ゾグリンだけ反映し、ほかの種類では Java と同じく無視する。オタマジャクシと行商人の `Age` は省く（警告あり） |
| `equipment` | △ | 手・頭・胴・脚・足の ID・個数・耐久値だけ。`body`・`saddle` と、耐久値以外のコンポーネントは省く |
| `Invulnerable`、`DeathLootTable`、`Marker`、`Silent`、`active_effects`、`Small`、`ShowArms`、`NoBasePlate`、`CustomNameVisible`、`Pose` | × | 省いて召喚・再配置する（警告あり） |
| `Passengers` | △ | [表示エンティティに乗せた mob 1 体](#表示エンティティの乗客)だけ。ほかの組は乗客を省く（警告あり） |
| 上記以外 | × | 省いて召喚・再配置する（警告あり） |

<!-- /generated -->

キーごとの理由は[初期状態の対応台帳](../entity-initial-state.md)にある。乗り物に乗ったエンティティは、[表示エンティティに乗せた mob 1 体](#表示エンティティの乗客)を除き、保存済みのものも再配置しない（警告 `ENTITY_PASSENGER`）。

## `data` と NBT の条件

BE のエンティティには Java の NBT がないため、ランタイムが決まったキーだけを組み立てる（仮想 NBT）。「条件」に種類がある行は、ほかの種類では実行時に失敗する。プレイヤーの NBT は Java と同じく書き込めない。

<!-- generated:entity-nbt -->

| キー | 読み取り | 書き込み | 削除 | セレクタの `nbt=` | 条件 |
| --- | --- | --- | --- | --- | --- |
| `Pos` | ○ | ○ | × | × |  |
| `Rotation` | ○ | ○ | × | × |  |
| `Motion` | ○ | ○ | × | × | 絶対値が 10 を超える成分は 0 にする |
| `UUID` | ○ | × | × | × | 変換前の個体は Java の UUID。それ以外は最初に読んだときにランタイムが割り当てる |
| `Dimension` | ○ | × | × | × | プレイヤーだけ（Java と同じ） |
| `CustomName` | ○ | ○ | ○ | × | 書けるのは固定の文字だけ。翻訳・スコア・セレクタを含む名前は書けない |
| `Tags` | ○ | ○ | ○ | × | 読み返す順序は Java でも一定しない |
| `Fire` | ○ | ○ | ○ | × |  |
| `OnGround` | ○ | × | × | ○ | 物理的に接地しているかを返す。`marker`・`interaction`・表示エンティティは Java と同じく接地を見ず、保存・召喚の値のまま、`tp` の後だけ `1b` になる |
| `Invisible` | ○ | ○ | ○ | × | 防具立てだけ |
| `NoGravity` | ○ | ○ | ○ | ○ | 防具立て・落下アイテム・落下ブロック・三叉槍・シュルカーの弾だけ |
| `data` | ○ | ○ | ○ | ○ | `marker` と `interaction`。後者は保存個体・召喚・マクロ引数で使え、空のときはキーが消える。`nbt=` は空の `data` を、Java 26.3 と同じくないものとして比べる |
| `interaction` | ○ | ○ | ○ | ○ | `interaction` だけ |
| `attack` | ○ | ○ | ○ | ○ | `interaction` だけ |
| `width` | ○ | ○ | ○ | ○ | `interaction` だけ。変換時にわかる大きさに限る |
| `height` | ○ | ○ | ○ | ○ | `interaction` だけ。変換時にわかる大きさに限る |
| `response` | ○ | ○ | ○ | ○ | `interaction` だけ。反応音は未確認 |
| `equipment` | ○ | ○ | ○ | × | 装備枠を Script API で扱える種類（プレイヤー）と、防具立て・ゾンビ・スケルトン・ピグリン・村人・銅ゴーレムだけ。後者は1つのスロットを `{id:…}` で絞ってから `id`・`count` を読む形と、成分のない値の書き込みだけで、ほかの形は種類がわかれば変換時に要対応、わからなければ警告になる。読めるコンポーネントは `damage`・`enchantment_glint_override`・`item_name`・`custom_data`・`custom_model_data` で、書けるのは `damage`・`custom_data`・`custom_model_data` だけ。ほかのコンポーネントを指すパスや条件は、`Inventory`・`SelectedItem`・`Item` でも変換時に要対応になる。`mannequin` は `data merge entity` で主手のみ変更できる |
| `HandItems` | × | × | × | × | 旧版（1.21.4 以前）の名前。旧版のワールド・パックでは読める |
| `ArmorItems` | × | × | × | × | 旧版（1.21.4 以前）の名前。旧版のワールド・パックでは読める |
| `Inventory` | ○ | ○ | ○ | × | プレイヤー（書き込み不可）・村人・ピグリンだけ |
| `SelectedItem` | ○ | × | × | ○ | プレイヤーだけ |
| `EnderItems` | ○ | × | × | × | プレイヤーだけ |
| `Item` | ○ | ○ | ○ | ○ | 落下アイテムと、召喚した額縁・エンティティを付けた保存済みの額縁だけ。`Item` 全体と `id`・`count`・`components` を書ける（範囲と差：[落下アイテム](#落下アイテムの中身)、[額縁](#額縁の中身)） |
| `Health` | ○ | ○ | ○ | × | 体力を持つ個体だけ。BE の最大体力までに収める。防具立てと落下アイテムは不可 |
| `active_effects` | × | × | × | ○ | `nbt=` は `id` だけを比べる。BE にない効果は不可。`effect` コマンドは使える |
| `BlockState` | × | × | × | ○ | 落下ブロックだけ。[読める個体](#落下ブロックの-blockstate)に限る |
| `fall_distance` | ○ | × | × | ○ | BE で 1 tick ごとの落下距離を積算する |
| `FallDistance` | ○ | × | × | ○ | Java 1.21.5 以降と同じく存在しない（読むと失敗し、`unless data` が成功する）。旧版（1.21.4 以前）のワールド・パックでは float の落下距離として読める |
| `SleepTimer` | ○ | × | × | ○ | プレイヤーだけ。BE の就寝状態から tick を数える |
| `XpLevel` | × | × | × | ○ | セレクタの `level=` は使える |
| `Passengers` | × | × | × | × | `execute if\|unless data entity` で有無だけを調べられる（`Passengers`・`Passengers[]`・`Passengers[N]`）。乗客の中身（`Passengers[0].id` など）は不可 |
| `Glowing` | × | × | × | × |  |
| `Invulnerable` | ○ | ○ | ○ | × | mob だけ。防具立て・トロッコ・ボートなど、BE が被ダメージのイベントを出さない種類は不可 |
| `Silent` | × | × | × | × |  |
| `NoAI` | ○ | ○ | ○ | × | 歩くモブの一部（召喚・再配置の初期状態と同じ種類）だけ。移動の速さを 0 にしてその場に止め、消すか 0 にすると元の速さに戻す。BE では止めた個体も向きを変える。種類は `type=` と、その種類だけが持つタグから判断し、確かめられない行には警告を出す。銅ゴーレムは、納品を始めた後に止めると BE は納品を終える |
| `weather_state` | ○ | ○ | ○ | × | `copper_golem` だけに効く（Java と同じ）。`oxidized` にすると像になり、ほかの段階に戻すと止まる。像になるまでの時間は個体ごとに違う |
| `PersistenceRequired` | × | × | × | × | 召喚・再配置のときだけ反映する |
| `CanPickUpLoot` | × | × | × | × |  |
| `DeathLootTable` | × | × | × | × |  |
| `Fixed` | × | × | × | × |  |
| `FromBucket` | × | × | × | × |  |
| `IsImmuneToZombification` | × | × | × | × |  |
| `CanBreakDoors` | × | × | × | × |  |
| `Sitting` | × | × | × | × |  |
| `Small` | × | × | × | × |  |
| `ShowArms` | × | × | × | × |  |
| `Pose` | × | × | × | × | 防具立ての関節の角度 |
| `pose` | ○ | ○ | ○ | × | `mannequin` の `standing` と `crouching`。ほかの姿勢は立位に近似する |
| `Age` | ○ | ○ | ○ | ○ | 落下アイテムと、幼体のある mob だけ。幼体と成体を切り替えられない種類（`skeleton_horse`・`zombie_horse`・`wandering_trader`）と、書く前から幼体だった個体の読み出しは不可 |
| `Marker` | × | × | × | × |  |
| `Offers` | × | × | × | × |  |
| `Owner` | ○ | ○ | ○ | × | 投射物・落下アイテム・オオカミ・ネコ・オウムだけ。飼い慣らした後の変更と解除は不可 |
| `Thrower` | ○ | ○ | ○ | × | 落下アイテムだけ。`execute on origin` に反映する |
| `PickupDelay` | ○ | ○ | ○ | ○ | 落下アイテムだけ。読めるのは書いた後。BE 固有の拾得遅延が残っている間は、短くしても拾えない |
| `variant` | ○ | ○ | × | × | LOAD ストラクチャーブロックが置いた絵画だけ。書くと同じ基準のブロックに新しい絵画を置き直し、タグ・名前・スコアを引き継ぐ。壁か空きが足りない絵柄は、次の tick に元の絵柄へ戻る（Java は最大 100 tick ほど残ってから落ちる）。ほかの種類の `variant` は実行時に失敗する |
| `facing` | ○ | × | × | × | LOAD ストラクチャーブロックが置いた絵画だけ。書き込みは不可 |
| 表示エンティティのキー（`transformation`、`billboard`、`interpolation_duration`、`teleport_duration`、`start_interpolation`、`brightness`、`view_range`、`shadow_radius`、`shadow_strength`、`glow_color_override`、`text`、`background`、`shadow`、`line_width`、`text_opacity`、`alignment`、`see_through`、`default_background`、`item`、`item_display`、`block_state`） | ○ | ○ | ○ | × | `data`・`execute store` で読み書きできる。`text` のスコアとセレクタは書いた時点の値に固定する（Java と同じ）。回転・せん断・不均一な拡大を含む 16 成分の行列、`keybind`・`nbt`・`object` の文字は書けない |
| NBT 全体（パスなし） | ○ | — | — | — | 落下アイテムだけ。種類は同じ行の `type=item` で判断し、書いていない行とほかの種類は不可。読めるキーだけを返す（[範囲](#落下アイテムの-nbt-全体)） |

<!-- /generated -->

`execute store … entity` は書き込み、`execute if data entity` と `function … with entity` は読み取りの列に従う。ブロックの NBT は[容器の `Items`](commands.md#容器の中身) だけ扱える。

`execute if|unless data entity <対象> {…}` のように根のフィルタで比べる条件は、書いたキーが全部読めるときだけ判定する。1つでも読めなければ、変換レポートに理由を出し、その行は失敗する。アイテムのキーは次のとおり（[実測](../findings/52-落下アイテムと接地の-NBT-セレクタ-482/1424-root-item-filter.md)）。

| 根のフィルタのキー | 範囲 |
| --- | --- |
| `SelectedItem` | プレイヤー。ほかの種類は不一致 |
| `Item` | 落下アイテムと、選べる額縁。ほかの種類は不一致（Java では雪玉なども `Item` を持つが、BE では読めない） |
| `Inventory`・`equipment` | プレイヤーだけ。ほかの種類では行が失敗する。`equipment` は、対象の種類がわからなければ警告になる |
| `EnderItems`・`HandItems`・`ArmorItems` | 未対応 |

- 比べられる中身は `nbt=` セレクタと同じ（[セレクタ](commands.md#セレクタ)）。`{…}.Item.count` のように、フィルタの後にパスを続けられる。
- 1.20.4 以前のパックの `Count` は `count` に直す。旧形式の `tag` を含むフィルタは未対応（[#1427](https://github.com/tapu18/silkport/issues/1427)）。

| 対象 | Java との差 | 根拠 |
| --- | --- | --- |
| `Motion` と位置の同時変更 | 同じ tick に位置と速度を変えると、BE では速度が効き始めるのが遅れることがある | [実測](../findings/36-仮想-NBT-の書き込みと-execute-store-380/01-仮想-NBT-の書き込みと-execute-store-380.md) |
| `Fire` | 消火した後の既定値は Java 26.3 に合わせる。1.21.4 の既定値（−1）は再現しない | [実測](../findings/37-名前-タグ-火-接地とフラグの仮想-NBT-381/01-名前-タグ-火-接地とフラグの仮想-NBT-381.md) |
| `OnGround` | Java は書き込めるが、BE では失敗する | 同上 |
| `NoGravity`（防具立て） | 防具立ての定義を上書きして再現する。同じ定義を上書きする別のパックとの併用は未確認 | [実測](../findings/37-名前-タグ-火-接地とフラグの仮想-NBT-381/02-防具立ての-NoGravity-の切り替え-513.md) |
| 落下アイテムの `Item` | 書き換えると新しい個体に置き換わる（[範囲と差](#落下アイテムの中身)） | [実測](../findings/38-エンティティの装備-インベントリ-アイテムの-NBT-382/1353-dropped-item-stack.md) |
| `nbt=` の数値の型 | Java と同じく型を区別する（`3` と `3b` は一致しない） | [実測](../findings/52-落下アイテムと接地の-NBT-セレクタ-482/01-落下アイテムと接地の-NBT-セレクタ-482.md) |

### 落下ブロックの `BlockState`

`nbt={BlockState:…}` は、種類がわかる個体だけを比べる（[実測](../findings/52-落下アイテムと接地の-NBT-セレクタ-482/1423-marker-falling-block-effects.md)）。わからない個体が候補に残ると、その行は失敗する。

| 落ちた理由 | 判定 |
| --- | --- |
| `summon falling_block` | ○ 種類と状態 |
| ランタイムが動かす `setblock`・`fill`・`clone`・構造物の配置で置かれたか、支えを失った。プレイヤーの設置・破壊、爆発で支えを失った | ○ 種類だけ。上に積まれたブロックも含む |
| 上と同じだが、状態を持つブロック（金床・怪しげな砂など） | △ 種類が違えば「一致しない」とわかる。同じ種類との比較は失敗する |
| ピストン、BE のコマンドのまま動くチェーン、再起動の前に置かれて再起動の後に落ちた | × 失敗する |

26.2 以前のパックの `{BlockState:{Name:…,Properties:{…}}}` は、書いた種類と状態の部分一致として判定する。`Name` のない条件は未対応にする。

## 落下アイテムの中身

`data modify|merge|remove entity … Item…`、`execute store … Item.count`、`item replace entity … contents`、`loot replace entity … container.0` で書き換えられる。BE は中身だけを変えられないため、ランタイムが同じ位置に新しい個体を出して置き換える（[実測](../findings/38-エンティティの装備-インベントリ-アイテムの-NBT-382/1353-dropped-item-stack.md)）。

| 項目 | 扱い |
| --- | --- |
| 引き継ぐもの | 位置・速度・向き・タグ・名前・スコア・UUID・所有者・`PickupDelay`・`Age`・火・`NoGravity`・`@e` の並び順。後の行の `@s` も同じアイテムを指す |
| 引き継がないもの | BE 固有の拾得遅延（最初からになる）、乗せている・乗っているエンティティとの関係、ランタイムが数える前からあったアイテムの経過時間 |
| 一部だけ変えられるコンポーネント | `custom_data`・`custom_model_data`・`damage`・`enchantment_glint_override`・`item_name`。`lore` は行の追加と、行ごとの変更・削除 |
| まるごと書くコンポーネント | `custom_name` と、[`give` で使えるもの](items-and-text.md#アイテムのコンポーネント)。消せるのは `custom_name`・`lore` と上の行のものだけ |
| `Item.components` 全体 | 命令に直接書いた値だけ。ほかから写すときは `Item` ごと写す |
| 写す元 | 額縁・別の落下アイテム・容器などからは、名前・説明・エンチャントも写る。storage を通すとこれらは落ちる（[NBT 全体](#落下アイテムの-nbt-全体)で写せば残る） |

書き換える行には警告 `DP_DROPPED_ITEM_REPLACED`（注意）を出す。

## 落下アイテムの NBT 全体

パスのない `data get entity` と `data modify … from entity` は、対象が落下アイテムだと同じ行からわかるとき（`@e[type=item,…]`、`if entity @s[type=item]` の後の `@s` など）だけ使える。`data modify entity <落下アイテム> {} merge from …` で別の落下アイテムへ写せる（[実測](../findings/38-エンティティの装備-インベントリ-アイテムの-NBT-382/1497-dropped-item-whole-nbt.md)）。

| 項目 | 扱い |
| --- | --- |
| 返すキー | `Pos`・`Motion`・`Rotation`・`UUID`・`Tags`・`CustomName`・`Fire`・`OnGround`・`NoGravity`・`Owner`・`Thrower`・`PickupDelay`・`Age`・`Item`。Java でキーがないときは入らない |
| わからないときに省くキー | `PickupDelay`（書いた後だけわかる）、ランタイムが数える前からあったアイテムの `Age` |
| 返さないキー | `Health`・`Air`・`Invulnerable`・`PortalCooldown`・`fall_distance` など |
| `Item` のコンポーネント | `Item` のパスで読めるものに加えて、名前・説明・エンチャント・`unbreakable`。名前と説明は書式コードつきの 1 本の文字列になり、翻訳を含む説明は省く。薬の種類・本の中身・染めた色などは入らない |
| `merge` の `UUID`・`OnGround` | 書いても変わらない。`UUID` は Java も元の値を保つ。`OnGround` は次の tick に物理で決まる |

読む行には警告 `DP_DROPPED_ITEM_NBT`（注意）を出す。

## 額縁の中身

`summon` で作った額縁と、選択用のエンティティを付けた保存済みの額縁の `Item` は、`data modify|merge|remove entity … Item…`、`execute store … Item.count`、`item replace entity … contents`（`container.0` も同じ）、`loot replace entity … container.0`（`contents` も同じ）で書き換えられる（[実測](../findings/04-Script-API/1417-write-frame-items.md））。`{}` か `minecraft:air` を書くと空になる。書けるパスとコンポーネントは[落下アイテム](#落下アイテムの中身)と同じ。

| 項目 | 扱い |
| --- | --- |
| 個数 | Java と同じく、いつも 1 個になる |
| 入れられる種類 | コマンドとデータパックに ID が出てくるアイテム。ほかの種類を storage・容器・プレイヤーの持ち物などから写すと、その行は失敗し、額縁は変わらない（警告 `CHAIN_FRAME_ITEM_TYPE`・`DP_FRAME_ITEM_TYPE`、注意） |
| 画面に出るもの | アイテムの種類。名前・`custom_data` などはランタイムが覚え、後のコマンドで読める |
| 額縁の回転 | 種類が変わる書き換えでは、召喚・保存したときの `ItemRotation` に戻る。プレイヤーが回した分は残らない |
| プレイヤーが取り出したアイテム | コマンドに値を直接書いた `Item` のほかは、名前や `custom_data` のないアイテムが出てくる |
| 旗 | 色と柄が出る。柄が出るのは、`Item` に値を直接書く行と、`summon` に書いた旗だけ。ほかから写した旗は、同じ色と柄を額縁に直接書く行があれば柄も出て、なければ色だけになる。`Item` 全体の読み取りには、どちらでも柄と `tooltip_display` が残る（[実測](../findings/04-Script-API/1468-frame-banners.md)）。`banner_patterns` だけを読み書きするパス、`give`・`item replace`・`loot` で渡す柄つきの旗、BE にない柄は使えない |
| 旧形式（1.20.4 以前）の `Item set value {id,Count,tag}` | `tag` の独自のキーと `CustomModelData` は変換する。旗では `BlockEntityTag.Patterns` と、`HideFlags`（1 と 64 のビットを含まない値）も変換する。ほかの専用キー（`display`・`Enchantments`・旗以外の `HideFlags` など）を含む値は、その行が失敗する（要対応） |
| 旧形式の `Item.Count` | 読み書きできる（[旧形式の個数](#旧形式の個数-count)） |
| 対象にできない額縁 | プレイヤーが置いた額縁（警告 `CHAIN_FRAME_SELECTOR`・`DP_FRAME_SELECTOR`） |

## 旧形式の個数 `Count`

1.20.4 以前のワールド・パックの `data … entity`・`execute if|unless data entity`・`execute store … entity` にある `Count` のパスは、`count` に直す（[実測](../findings/09-コマンドの文法-Java-26-3/1524-legacy-item-counts.md)）。アイテムを絞るフィルタ（`Inventory[{id:…,Count:3b}]`）の `Count` と、`Inventory`・`HandItems`・`ArmorItems` に直接書く値の `Count` も同じ。

| パス | 読み取り | 書き込み |
| --- | --- | --- |
| `Item.Count` | 落下アイテム・額縁 | `set`・`remove`・`execute store`。Java 1.20.4 と同じく byte に切り詰め、0 以下・数でない値・削除ではアイテムがなくなる（落下アイテムは消え、額縁は空になる）。額縁はいつも 1 個。BE の最大の重ね数を超える個数では、その行が失敗する |
| `SelectedItem.Count`・`EnderItems[…].Count` | プレイヤー | Java でも不可（要対応） |
| `Inventory[…].Count` | プレイヤー・村人・ピグリン | 村人・ピグリンだけ。個数がなくなったアイテムは消える |
| `HandItems[…].Count`・`ArmorItems[…].Count` | 防具立て・ゾンビ・スケルトン・ピグリン・村人・銅ゴーレム。`HandItems[{id:…}].Count` のように種類で絞る。`HandItems[0].Count` のような番号の形は、スロットが空でなければ行が失敗する（警告 `CHAIN_ENTITY_EQUIPMENT_TARGET`・`DP_ENTITY_EQUIPMENT_TARGET`） | 不可（要対応）。`HandItems[0]` へのアイテム全体の書き込みは使える |
| チェスト付きエンティティの `Items[…].Count` | 不可（要対応） | 不可（要対応） |

- 読んだ値は、Java 1.20.4 と同じく byte（`5b`）になる。
- チェーンや関数で動く `tellraw`・`title`・`bossbar` の JSON テキストの `nbt`（`entity` と `block`）にある `Count` も同じ（[実測](../findings/09-コマンドの文法-Java-26-3/1571-legacy-loaded-counts.md)）。読めるパスは上の表の「読み取り」と、容器の `Items[…].Count`。旧 `tag` を参照するパスは変換できない（要対応）。`interpret` で storage などから読んだテキストの中の `nbt` は直さない。

### 旧形式の `HandItems`・`ArmorItems`・`Inventory` の値

1.21.4 以前のワールド・パックの `summon`・`data merge entity`・`data modify entity … set value` に書く値（[実測](../findings/09-コマンドの文法-Java-26-3/1571-legacy-loaded-counts.md)）。1.20.4 以前では Java と同じく、`Count` を byte に切り詰め、`Count` がないか 0 以下のアイテムは空にする。リストに足りないスロットは空になる。

| 命令 | 使える | 使えない |
| --- | --- | --- |
| `summon` の `HandItems`・`ArmorItems`（表示エンティティの `Passengers` の中も） | `equipment` と同じ。全部のスロットの ID・個数 | 独自のデータ・名前などは省く（警告あり）。`Inventory` は省く（警告あり） |
| `data merge entity` と `set value` の `HandItems`・`ArmorItems` | 防具立て・ゾンビ・スケルトン・ピグリン・村人・銅ゴーレム。1 回の命令で変わるスロットが 1 つのとき | アイテムを 2 つ以上書く値、`tag`・`components` を持つアイテム、`type=` でほかの種類とわかる対象、`merge` でほかのキーと一緒に書く値（どれも要対応）。変わるスロットが 2 つ以上になるかを変換時に判断できない行（1 つを書き、もう 1 つを空にする）は、実行時に失敗することがある |
| `data merge entity` と `set value` の `Inventory` | 村人・ピグリン | `merge` でほかのキーと一緒に書く値（要対応） |

- 空のスロットに空のアイテムを書く `HandItems` は、Java では成功することがあるが、BE では「変更なし」で失敗する。

## 代替エンティティの近似

| 種類 | 再現するもの | 再現しないもの・差 | 根拠 |
| --- | --- | --- | --- |
| `marker` | 位置・タグ・UUID・固定の文字の `CustomName`・`data` | 召喚の NBT のほかのキー（`Silent` など）は省く（警告あり）。クライアントで見えないことは未確認 | [実測](../findings/53-marker-の代替と仮想-NBT-484/02-marker-runtime-500.md)、[名前](../findings/53-marker-の代替と仮想-NBT-484/03-marker-custom-name-990.md) |
| `interaction` | 当たり判定の大きさ、クリックの記録（`interaction`・`attack`）、保存個体と召喚のカスタム `data` | 変換時にわからない大きさへの変更は失敗する。実クライアントの右クリックと反応音は未確認 | [当たり判定とクリック](../findings/04-Script-API/491-interaction-runtime.md)、[カスタム data](../findings/02-Java版の保存形式-26-3-DataVersion-5023/1036-entity-custom-data.md) |
| `text_display` | 固定の文字、背景、均一な拡大 | 不透明度、文字揃え、折り返し、四元数の回転、不均一な拡大、向きを固定する表示、補間。表示数の上限で出ないことがある。見た目は未確認 | [実測](../findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/461-summon-initial-nbt.md) |
| `item_display`・`block_display` | 位置・タグ・NBT。石・丸石・土・オークの板材・オークのハーフブロック・オークの原木・金ブロック・エメラルドブロック・ダイヤ・ダイヤの剣・リンゴ・棒・鉄インゴットは形も描く。`item_display` は、ワールドに同梱されたリソースパックがモデルを決めるアイテムも描き、`custom_model_data` の書き換えで切り替わる | ほかのモデルは描かない（警告 `CMD_DISPLAY_MODEL`）。回転・補間・明るさ・影は反映しない。同梱パックのモデルの近似・省略は警告 `WORLD_RESOURCE_PACK_MODEL` に出る。見た目は未確認 | [実測](../findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/658-display-models.md) |

表示エンティティの NBT は、召喚・再配置の後も `data` と `execute store` で変えられる（[実測](../findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/890-display-nbt-writes.md)）。値は Java と同じ形で保存し、次の点は画面に反映しない、または変換できない。

- `item_display`・`block_display` の変形の変更と、補間の動きは描かない。変形を変えると、変形なしで生成したモデルがあればそれを使う。モデルは変換時に決まる `item`・`block_state` の値から作るため、実行時に決まる値のモデルは出ないことがある。
- 26.2 以前のパックで、`block_state` の `Name` だけを指すパス、`Name` のない `merge`、`storage` から入れる値、全体の読み出しは、値が変換時に決まらないため理由を付けて未対応にする。
- 26.2 以前のパックの `execute if|unless data entity <対象> {block_state:{Name:…,Properties:{…}}}` は、書いた種類と状態の部分一致として判定する（[実測](../findings/40-表示エンティティの変形-表示設定-仮想-NBT-383/1419-block-state-conditions.md)）。`Properties` を省けば種類だけを比べる。`Name` のない条件、`Name`・`Properties` 以外の要素を含む条件、条件以外（`data get` など）の同じフィルタは未対応。マクロ行では `Properties` に状態を1つ以上書いた条件だけを変換する。
- 26.2 以前のパックの `summon` と `data modify … block_state set value` で省いた状態は、ブロックの既定値で補う。`merge`・マクロ行・26.3 の書き方では書かれた状態だけを保持し、Java が補う既定の状態は読めない。
- `text` に入れたセレクタの結果には、チームの飾りとプレイヤーのクリック・ホバーの情報が付かない。

### 表示エンティティの乗客

`text_display`・`item_display`・`block_display` に乗せた mob 1 体は、`summon` の `Passengers` でも保存済みの組でも、乗せたまま置く（[実測](../findings/04-Script-API/1426-display-passenger.md)）。台の `tp` に付いて動き、`execute on passengers`・`on vehicle` と `Passengers` の有無の条件が Java と一致する。次の点は再現しない。

- 乗客が2体以上、乗客の乗客、BE が席に乗せない種類（`enderman`・`warden`・`creaking`・魚の仲間など）、mob でない乗客は、乗客を省く（警告あり）。構造物テンプレートの中の組も乗客を省く。
- 乗客の NBT は、[召喚の初期状態](#召喚と保存エンティティの初期状態) と同じ範囲で反映する。
- 乗客のいる台を別のディメンションへ `tp` すると失敗する。
- ゾンビなど一部の種類は、座る高さが Java と 0.2 ブロックほど違う。
- 台を `tp` した同じ tick に BE のコマンドのまま動く行は、乗客を元の位置で見る。
