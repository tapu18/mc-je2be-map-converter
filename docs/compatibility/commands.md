# コマンドの非対応と既知の誤差

[記号と確度の読み方](README.md#読み方)を先に見る。表の部分は [`npm run docs:compatibility`](README.md#再生成) が作る。

- [コマンド一覧](#コマンド一覧)
- [`execute` の修飾句と条件](#execute-の修飾句と条件)
- [セレクタ](#セレクタ)
- [既知の誤差](#既知の誤差)
- [BE のブロックに残らない状態](#be-のブロックに残らない状態)
- [スコアの評価基準](#スコアの評価基準)
- [ゲームルール](#ゲームルール)
- [コマンドごとの形](#コマンドごとの形)

## コマンド一覧

<!-- generated:command-overview -->

- **全部の形を受け付ける**：[`advancement`](#advancement)、[`attribute`](#attribute)、[`bossbar`](#bossbar)、[`damage`](#damage)、[`experience`](#experience)（別名 `xp`）、[`gamemode`](#gamemode)、[`kill`](#kill)、[`playsound`](#playsound)、[`return`](#return)、[`rotate`](#rotate)、[`say`](#say)、[`schedule`](#schedule)、[`setworldspawn`](#setworldspawn)、[`spawnpoint`](#spawnpoint)、[`spectate`](#spectate)、[`tag`](#tag)、[`teleport`](#teleport)（別名 `tp`）、[`tellraw`](#tellraw)、[`title`](#title)、[`trigger`](#trigger)、[`weather`](#weather)
- **一部の形・値だけ受け付ける**：[`clear`](#clear)、[`clone`](#clone)、[`data`](#data)、[`difficulty`](#difficulty)、[`effect`](#effect)、[`fill`](#fill)、[`forceload`](#forceload)、[`function`](#function)、[`give`](#give)、[`item`](#item)、[`loot`](#loot)、[`particle`](#particle)、[`place`](#place)、[`random`](#random)、[`recipe`](#recipe)、[`scoreboard`](#scoreboard)、[`setblock`](#setblock)、[`summon`](#summon)、[`time`](#time)。`execute` は[修飾句と条件](#execute-の修飾句と条件)、`gamerule` は[ゲームルール](#ゲームルール)
- **どの形も受け付けない**（実行すると失敗する）：`ban`、`ban-ip`、`banlist`、`compute`、`datapack`、`debug`、`defaultgamemode`、`deop`、`dialog`、`enchant`、`fetchprofile`、`fillbiome`、`help`、`jfr`、`kick`、`list`、`locate`、`me`、`msg`・`tell`・`w`、`op`、`pardon`、`pardon-ip`、`perf`、`posteffect`、`publish`、`reload`、`ride`、`save-all`、`save-off`、`save-on`、`seed`、`setidletimeout`、`spreadplayers`、`stop`、`stopsound`、`stopwatch`、`swing`、`team`、`teammsg`・`tm`、`test`、`tick`、`transfer`、`unpublish`、`version`、`waypoint`、`whitelist`、`worldborder`

<!-- /generated -->

コマンドブロックは、BE のコマンドで表せるチェーンを BE に残し、それ以外をランタイムへ移す。どちらにもできない命令は BE で動かない（警告 `CHAIN_UNSUPPORTED`・`CHAIN_BLOCK_SKIPPED`）。

## `execute` の修飾句と条件

<!-- generated:execute-forms -->

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `execute align <axes>` | ○ |  |
| `execute anchored <anchor>` | ○ |  |
| `execute (as\|at) <targets>` | ○ |  |
| `execute (facing\|rotated) …` | ○ |  |
| `execute (if\|unless) biome <pos> <biome>` | ○ |  |
| `execute (if\|unless) block <pos> <block>` | ○ |  |
| `execute (if\|unless) blocks <start> <end> <destination> (all\|masked)` | ○ |  |
| `execute (if\|unless) data block <source> <path>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `execute (if\|unless) data entity <source> <path>` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `execute (if\|unless) data storage <source> <path>` | ○ |  |
| `execute (if\|unless) dimension <dimension>` | ○ | カスタムディメンションは BE にないため、`if` は常に不成立 |
| `execute (if\|unless) entity <entities>` | ○ |  |
| `execute (if\|unless) function <name>` | ○ |  |
| `execute (if\|unless) items (block\|entity) <source> <slots> <item_predicate>` | △ | 受け付けない値の例: `#minecraft:logs`。受け付けない理由: このアイテム・条件・修飾子に未対応 |
| `execute (if\|unless) loaded <pos>` | ○ |  |
| `execute (if\|unless) predicate <predicate>` | △ | 受け付ける値の例: `a:b`。受け付けない理由: この修飾句・条件をランタイムが実行できない。条件の JSON をコマンドに直接書く形は未対応。データパックの ID で指定する |
| `execute (if\|unless) score <target> <targetObjective> …` | ○ |  |
| `execute (if\|unless) slots (block\|entity) <source> <slots>` | × | この修飾句・条件をランタイムが実行できない |
| `execute (if\|unless) stopwatch <id> <range>` | × | この修飾句・条件をランタイムが実行できない |
| `execute in <dimension>` | △ | 受け付けない値の例: `a:b`。受け付けない理由: BE にないディメンションは指定できない |
| `execute on (attacker\|target)` | △ | `interaction` だけ。`target` は最後に右クリック、`attacker` は最後に左クリックしたプレイヤーを選ぶ。モブの攻撃対象・最後の攻撃者は選べず、その行は失敗する |
| `execute on (controller\|leasher\|origin\|owner\|passengers\|vehicle)` | ○ |  |
| `execute positioned as <targets>` | ○ |  |
| `execute positioned over <heightmap>` | × | 高さマップを条件に使えない |
| `execute positioned <pos>` | ○ |  |
| `execute store (result\|success) block <target> <path> (byte\|double\|float\|int\|long\|short) <scale>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応。看板のワックス状態（`is_waxed`）と容器の `Items` だけ |
| `execute store (result\|success) bossbar <id> (max\|value)` | ○ |  |
| `execute store (result\|success) entity <target> <path> (byte\|double\|float\|int\|long\|short) <scale>` | △ | 受け付ける値の例: `Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `execute store (result\|success) score <targets> <objective>` | ○ |  |
| `execute store (result\|success) storage <target> <path> (byte\|double\|float\|int\|long\|short) <scale>` | ○ |  |
| `execute summon <entity>` | △ | 受け付けない値の例: `minecraft:illusioner`。受け付けない理由: この種類を召喚できない |

<!-- /generated -->

## セレクタ

<!-- generated:selectors -->

| 条件 | `execute as` など | `kill`・`tag`・`effect`・`tp` | ほかの BE コマンド（`gamemode` など） | 差 |
| --- | --- | --- | --- | --- |
| 条件なし | ○ | ○ | ○ |  |
| `type` | ○ | ○ | — |  |
| `type`（タグ） | ○ | ○ | — |  |
| `name` | ○ | ○ | ○ | ほかの BE コマンドでは、プレイヤー以外の名前の比べ方が異なる（警告 `CMD_SELECTOR_NAME`・`DP_SELECTOR_NAME`）。村人の職業などデータで変わる種類の名前は読めない（警告 `CHAIN_SELECTOR_NAME_TARGET`・`DP_SELECTOR_NAME_TARGET`） |
| `tag` | ○ | ○ | ○ |  |
| `scores` | ○ | ○ | ○ |  |
| `distance` | ○ | ○ | ○ |  |
| `x`・`y`・`z` | ○ | ○ | ○ |  |
| `dx`・`dy`・`dz` | ○ | ○ | ○ | BE コマンドで選ぶときは、箱の面に接するだけのエンティティも選ぶことがある（警告 `CMD_SELECTOR_VOLUME_TOUCH`・`DP_SELECTOR_VOLUME_TOUCH`） |
| `x_rotation`・`y_rotation` | ○ | ○ | ○ |  |
| `level` | ○ | ○ | ○ |  |
| `gamemode` | ○ | ○ | ○ |  |
| `limit`・`sort` | ○ | ○ | ○ |  |
| `advancements` | ○ | ○ | × |  |
| `predicate` | ○ | ○ | × | 対応する条件は[データパック](datapacks.md#predicate) |
| `team` | △ | × | × | 所属を移していないため、誰もチームに入っていない扱いになる。`team=a` は常に不一致、`team=!a` は全員に一致する |
| `nbt`（`OnGround`） | ○ | ○ | × |  |
| `nbt`（`fall_distance`・`FallDistance`） | ○ | ○ | × |  |
| `nbt`（`SleepTimer`） | ○ | ○ | × |  |
| `nbt`（`data`・`BlockState`・`active_effects`） | ○ | ○ | × | `marker` と `interaction` の `data`、[落下ブロックの種類](entities.md#落下ブロックの-blockstate)、効果の `id` だけ |
| `nbt`（`SelectedItem`・`Item`） | ○ | ○ | × | `id`・`count` と `custom_data`・`custom_model_data`・`damage`・`enchantment_glint_override`・`item_name` を比べる |
| `nbt`（プレイヤーの `Inventory`・`equipment`） | ○ | ○ | × | `@a`・`@p`・`@r`・`@s`・`type=player` だけ。`Inventory` では `Slot` も比べられる。アイテムのキーとコンポーネントは `SelectedItem`・`Item` と同じ |
| `nbt`（`Tags`） | × | × | × |  |

<!-- /generated -->

## 容器の中身

`data … block`、`data … from|string block`、`execute if|unless data block`、`execute if|unless block …{NBT}`、`execute store … block`、`function … with block`、`setblock …{Items:[…]}` は、次の範囲の `Items` と `lock`、飾り壺の `item` を扱う。範囲外は変換レポートに理由付きで出し（`DP_BLOCK_NBT`、`setblock` は `DP_NATIVE_UNSUPPORTED`）、その行は実行時に失敗する。

| 項目 | 範囲 |
| --- | --- |
| ブロック | チェスト、トラップチェスト、銅のチェスト、樽、シュルカーボックス、ホッパー、ディスペンサー、ドロッパー、かまど、燻製器、溶鉱炉、醸造台。**つながった大きいチェストは不可**（[#956](https://github.com/tapu18/silkport/issues/956)） |
| 読み書きできるキー | `Slot`、`id`、`count`、`components` の `damage`・`custom_data`・`custom_model_data`・`item_name` |
| `components."minecraft:item_name"` の読み出し | `give`・`item replace`・容器への書き込みで保存した Java の値を読める |
| 書くだけのコンポーネント | `give` で使えるものはすべて書ける（[一覧](items-and-text.md#アイテムのコンポーネント)）。見た目と働きの差は `give` と同じ警告 `DP_ITEM_APPEARANCE`・`DP_ITEM_EFFECT` で出す（#1059）。storage などから写す値の差は変換時にわからず、警告しない。`can_break`・`can_place_on` は命令に直接書いた値だけで、storage から写すと失敗する |
| `written_book_content` | 著者 `author` と題 `title.raw` を読み出して条件に使える。空の彫刻された本棚からプレイヤーが入れた本も対象（#1077）。本棚に確認できない本がある場合は `if data block` と `unless data block` が失敗する。容器への既存の書き込みに対応する |
| 個数 | BE の最大数まで。それより多いと失敗する |
| 読むだけのキー | 座標 `x`・`y`・`z` |
| `lock`（容器の鍵、1.21.2 以降） | 読み・書き・条件・`setblock` に対応する。条件は `items`（ID）・`count`・`components`（`custom_name`・`item_name`・`custom_data`・`custom_model_data`・`enchantment_glint_override`）・`predicates`（`custom_data`・`damage`・`custom_model_data`）。アイテムタグとほかの成分は不可で、その行は失敗し、容器は開いたままになる。`execute store … lock` は不可 |
| `LootTable`（容器の中身のルートテーブル） | `data modify block … LootTable set value "<表>"` だけ。元の中身を消し、データパックの表の結果をその場で空きスロットへ散らして入れる（[Java との差](#容器の-loottable)）。バニラの表とデータパックにない表は入れられず、行は失敗して元の中身が残る。読み出し・条件・`remove`・`merge`・`set from` は不可 |
| LOAD ストラクチャーブロック | `name` の読み書きと条件、`mode`・`posX`〜`posZ`・`rotation`・`mirror`・`ignoreEntities`・`powered` の読み出しと条件。ワールドに保存されていたブロックだけ（[詳細](datapacks.md#load-ストラクチャーブロック)） |
| 飾り壺の `item` | 読み出しと条件だけ。`id`・`count`・`components` の範囲は容器の `Items` と同じ。書き込みと `setblock decorated_pot{item:…}` は不可（[読み方と制限](#飾り壺の-item)） |
| 動いているピストン | `blockState`・`progress`・`extending`・`facing`・`source` の条件だけ（[範囲と制限](#動いているピストン)）。書き込みは不可 |
| ほかのキー（`Lock`・`BurnTime` など） | 読み書きできない。`setblock` では警告して省く。`Items` がなく `LootTable` だけの `setblock` は失敗する |
| 1.20.4 以前の書き方 | `Count` と、`tag` の独自のキーと `CustomModelData` は新しい形に直す。パスで `tag` の中へ書く行の範囲は[別の表](items-and-text.md#旧アイテム-tag-への書き込み)。容器から storage に写した値は新しい形（`count`・`components`）になる |

### 動いているピストン

`execute if|unless block <位置> moving_piston{…}` と `execute if|unless data block <位置> {…}` で、ピストンが運んでいるブロックを調べられる（[実測](../findings/04-Script-API/1420-moving-piston.md)、[シナリオ](../../scenarios/convert/moving-piston.json)）。

| 値 | 範囲 |
| --- | --- |
| `blockState` | ブロックの種類だけを書いた条件。26.2 までは `{Name:"…"}`、26.3 は状態のないブロックが `"…"`、あるものが `{id:"…"}`。`Properties`・`properties` を書いた条件は不可 |
| `progress` | 動き始めの tick が `0.0f`、次の tick が `0.5f` |
| `extending`・`facing`・`source` | Java と同じ値。`facing` の型は作品の版に合わせる（1.21.4 まで int、1.21.5 から byte） |
| `block_state` | Java にもない名前。`if` は成立せず、`unless` は成立する |

- 種類を調べるとき、ランタイムは近くの空いた場所 2 か所にブロックを一瞬だけ置き、その tick のうちに消す。置く場所が見つからないときは `if` も `unless` も成立せず、コンテンツログに位置と理由を 1 回出す。
- BE の状態が 32 通りを超えるブロックと、BE で別の Java のブロックと同じになるブロックは、種類を調べられない。マクロの行の `blockState` も不可。どちらも変換レポートに `DP_BLOCK_NBT` が出る。
- Java では、伸びる途中の頭と縮む途中の本体の位置も `moving_piston` になる。BE ではならないので、その位置の条件は Java と結果が違う。
- BE のピストンは、動力の変化から動き始めるまでが Java より 2 tick 長い。

### 飾り壺の `item`

BE のスクリプトは壺の中身を直接読めない。壺を同じチャンクの空いている場所に複製して壊し、落ちたアイテムを読んで、その場で消す（[実測](../findings/04-Script-API/1033-decorated-pot-item.md)）。元の壺は変わらない。

- 複製先は、上下と四方も空気のブロックに限る。チャンク内に見つからないときは、`if data block` も `unless data block` も成立せず、コンテンツログに壺の位置と理由を1回出す。
- 読むたびに、近くのプレイヤーに壺の壊れる粒子が届く。ランタイムは、壺を置き換える命令がない限り、同じ tick の読み取りを壺ごとに1回にまとめる。
- 壺を別のブロックに置き換えると、BE は中身を落とす。ランタイムは、Java で落ちない置き換えのときに、落ちたアイテムをその場で消す（[実測](../findings/04-Script-API/1167-decorated-pot-replace.md)）。次の2つは対象外で、中身が落ちる（[実測](../findings/04-Script-API/1217-pot-replace-without-runtime.md)）。調べた配布マップに、保存された壺の中身がこれで落ちる箇所は見つからなかった。
  - BE のコマンドのまま残るコマンドブロックの `setblock`・`fill`・`clone`・`structure load` での置き換え
  - 読み込まれていないチャンクへの構造物の配置（LOAD ストラクチャーブロックを含む）。中身は、後でチャンクが読み込まれたときに落ちる
- `LootTable` を持ち、まだ中身を作っていない壺は、Java では `item` がなく、BE では読むたびに表から作ったアイテムが見える。

### 容器の `LootTable`

Java は、容器が次に開けられる・ホッパーで抜かれる・壊されるなどの時に中身を作る。BE ではスクリプトから `LootTable` を設定できないので、行を実行した時に作る。入るアイテムの種類と個数、スタックの分け方、あふれた分が消えることは Java と同じ（[実測](../findings/04-Script-API/1032-container-loot-table.md)）。作る時が早いため、次の点が違う。

- 開ける前から中身がある。`data get block … Items` や `if data block … Items` は、Java では何も見えず、BE では中身が見える。
- `if data block … LootTable` などで、まだ開けていないことを調べられない。その行は未対応として報告する。
- 設定した後の `data modify … Items` は、Java では捨てられ、BE では中身を変える。`data remove … Items` は、Java では中身が後で作られ、BE では中身が消える。
- 表の条件は、行を実行した時の状態で決まる。`this` は開けたプレイヤーでなく、行の実行者になる。
- 開けないまま同じ表をもう一度設定すると、Java は失敗して何も変えず、BE は成功して中身を作り直す。
- `LootTableSeed` は使わない。中身は毎回変わる。

## 既知の誤差

受け付ける形でも、次の点は Java と違う。

| コマンド | Java との差 | 根拠 |
| --- | --- | --- |
| `clone … move` | 移動元と移動先が重なると、BE は何も動かさず失敗する。重なりが変換時にわかれば受け付けず、わからなければ警告する | [実測](../findings/05-コマンドの意味の違い/clone-fill-setblock-387.md) |
| `clone`・`fill`・`setblock` | ブロックの ID は 28 通りの配置で一致した。`destroy` で落ちるもの・更新の順序・`clone`・`setblock` の結果値は比べていない | 同上 |
| `fill`（結果の値） | Java の結果は変えたブロックの数、BE は成功すると 1。ランタイムは数え直して Java に合わせる。`hollow` と `outline` は数えず、関数では 1 になり、チェーンでは結果の値を使う行を受け付けない | [実測](../findings/05-コマンドの意味の違い/1016-fill-volume.md) |
| `fill`・`clone`（32,768 ブロックを超える範囲） | BE は何も変えずに失敗する。`fill` は `max_block_modifications` の値まで、ランタイムが分割して実行する。`clone` と、`fill` の `hollow`・`outline` は実行できず、変換レポートが行ごとに知らせる | 同上 |
| `effect give`（成否と結果の値） | ランタイムは変わった対象を数えて Java に合わせる。粒子の表示だけが変わる場合は Java が成功、変換後は失敗になる。同じ tick に即時効果を重ねた2回目は Java が失敗、変換後は成功になる（#1119）。コマンドブロックのまま残るチェーンは合わせず、効果が変わらなくても後ろの条件付きブロックが動く（#1120）。残る効果は一致する | [実測](../findings/05-コマンドの意味の違い/917-effect-give-result.md) |
| `kill`（防具立て） | BE のコマンドブロックに残る `kill` で装備が落ちるかは未確認。ランタイムの `kill` では Java と同じく落ちない | [実測](../findings/05-コマンドの意味の違い/709-armor-stand-kill-drops.md) |
| `tp`（向き） | BE は、ランタイムが管理しない個体の縦の向きを数 tick で 0 に戻す。ランタイムが向きを設定した個体は保つ | [実測](../findings/05-コマンドの意味の違い/427-entity-pitch.md) |
| `spawnpoint`・`setworldspawn` | リスポーン時の向きを落とす | [形の表](#spawnpoint) |
| `forceload` | 領域の部分的な解除、重なり、`remove all` の影響は Java と違い得る（警告あり）。単独チャンクの追加は一致した | [実測](../findings/05-コマンドの意味の違い/462-forceload.md) |
| `scoreboard players display name` | 別名は保存するが、画面には元の保持者名が出る | [実測](../findings/05-コマンドの意味の違い/386-score-display-runtime.md) |
| `scoreboard objectives add`（統計の基準） | [対応する評価基準](#スコアの評価基準)だけ。ほかの基準の目的は作れず、行が失敗する | [実測](../findings/05-コマンドの意味の違い/scoreboard-の評価基準-385.md) |
| `scoreboard players operation` | 割り算と余りの丸め方、桁あふれは BE のコマンドと Java で違うが、ランタイムが Java の結果に合わせる | [実測](../findings/05-コマンドの意味の違い/01-コマンドの意味の違い.md) |
| `execute if block`（ブロックタグ） | バニラとデータパックのタグを、変換元の Java の版で解決して使う。タグの中と外の Java ブロックが BE で同じブロックになるとき（`kelp` と `kelp_plant`、`flower_pot` と植木鉢の植物など）は判定できず、`if` も `unless` も失敗する。変換レポートの `DP_BLOCK_TAG_AMBIGUOUS` などに出す | [実測](../findings/35-execute-if-unless-の条件-377/05-ブロックタグの条件-1275.md) |
| `fill … replace #<タグ>` | バニラとデータパックのタグを、変換元の Java の版で解決し、BE の ID ごとに `fill` を実行する。成否と変更数は Java に合う。BE で同じブロックになるタグの外のブロックも置き換わり、対応表にないブロックと、BE のコマンドで指定できないブロック（`moving_piston`、`end_gateway`、羊毛・コンクリートの重ねたハーフブロックなど）は置き換わらない。どちらも変換レポートの警告に出す。`clone … filtered #<タグ>` は未対応 | [実測](../findings/05-コマンドの意味の違い/1422-fill-block-tag.md) |
| `if\|unless block`・`fill … replace`・`clone … filtered`（床・天井のボタンとレバーの `facing`） | BE のブロックに向きが残らないため、ランタイムが座標ごとに覚えて判定する。プレイヤーが置いたものなど、向きがわからないときは失敗する。[詳細](#be-のブロックに残らない状態) | [実測](../findings/35-execute-if-unless-の条件-377/06-失われる向きの条件-1341.md) |
| `if\|unless block`・`fill … replace`・`clone … filtered`（そのほかの、BE に残らない状態） | 状態が違うブロックを見分けられず、条件は `if` も `unless` も失敗する。[対象の一覧](#be-のブロックに残らない状態) | 同上 |
| `if\|unless block`（`stone`・`sand`・`dirt` など 12 種類） | BE の条件は、昔 ID を共有していた別の種類（`stone` と花崗岩など）にも一致する。ランタイムは種類の ID も比べる。コマンドブロックに残す `if` には別の種類を除く条件を足し、`unless` を含むチェーンはランタイムで動かす | [実測](../findings/35-execute-if-unless-の条件-377/09-旧-ID-を引き継ぐ種類の条件-1500.md) |
| `clone … filtered`（同じ 12 種類） | BE の `clone` は別の種類も写す。コマンドブロックの `clone` はチェーンごとランタイムで動かし、範囲に別の種類があれば、ランタイムがブロックを選んで 1 個ずつ写す | [実測](../findings/05-コマンドの意味の違い/1547-clone-filter-shared-ids.md) |
| `if\|unless block`・`fill … replace`・`clone … filtered`（`water_cauldron`・`wall_torch`・壁の頭など） | BE では空の大釜・床の松明・床の頭と同じ ID の状態違いになる。条件は状態で区別する。コマンドブロックに残す `if` には別のブロックを除く条件を足し、`unless`・`fill`・`clone` を含むチェーンはランタイムで動かす。範囲が重なる `clone … filtered … force` は変換しない | [実測](../findings/35-execute-if-unless-の条件-377/10-同じ-ID-の別のブロックの条件-1568.md) |
| `clone … filtered`・`masked`（範囲の重なり） | `force`・`move` がなければ Java は失敗するが、BE の `clone` は写す。ランタイムが座標を調べて失敗させる。コマンドブロックの `clone` は、重なるとわかればチェーンごとランタイムで動かし、変換時にわからなければ警告を出して BE のコマンドのまま残す | [実測](../findings/05-コマンドの意味の違い/1587-clone-overlap.md) |
| `execute if block`・`blocks`（空気） | BE の空気は1種類なので、`air`・`cave_air`・`void_air` を同じ空気とみなす | [実測](../findings/35-execute-if-unless-の条件-377/04-空気の条件-1223.md) |
| `execute if biome`・`loaded` | 読み込み範囲の境界は Java と比べていない | [実測](../findings/35-execute-if-unless-の条件-377/02-ランタイムのワールド読み取り-470.md) |
| `execute on controller` | プレイヤーが乗った場合は Java と比べていない | [実測](../findings/39-execute-on-の関係参照-378/01-execute-on-の関係参照-378.md) |
| `execute store … block` | 看板のワックス状態と[容器の `Items`](#容器の中身)だけ | [実測](../findings/04-Script-API/889-container-nbt.md) |
| `setblock`（中身を書かない容器） | 同じ状態の容器に置き直すと、Java は失敗して中身を残し、BE は失敗を返しつつ中身を空にする | [実測](../findings/04-Script-API/889-container-nbt.md) |
| `damage` | 標準の種別の成否・量・無敵時間・難易度の補正・ノックバックは一致した。`generic`（種別の省略を含む）・`in_wall`・`cramming`・`dragon_breath`・`outside_border` は死亡メッセージが変わる（警告 `DP_DAMAGE_CAUSE`）。データパック独自の種別は行が失敗する（#1207） | [実測](../findings/05-コマンドの意味の違い/962-damage.md) |
| `spectate` | 視点は、対象の目の位置と向きに毎 tick 合わせるカメラで近似する。成否・追従・解除の条件は一致した。クリーパーなどモブ固有の画面効果、プレイヤーの操作による観戦対象の切り替えは再現しない。牛など目の高さが違う種類がある（#801） | [実測](../findings/05-コマンドの意味の違い/1137-spectate.md) |
| `trigger`（プレイヤーの入力） | BE では `/je2be:trigger <名前>` と入力する（警告 `SCORE_TRIGGER_INPUT`） | [実測](../findings/04-Script-API/724-player-trigger-input.md) |
| 大量の分岐 | 1 回の実行で分岐 10,000、命令 100,000、入れ子 128 を超えた処理と、1 tick で 4,000 ms（`load` は 5,000 ms）を超えた処理は止まる | [実測](../findings/08-性能/1242-branch-budget.md) |

## BE のブロックに残らない状態

Java のブロックの状態のうち、BE のブロックにないものは、条件で名指ししても直接は比べられない。

**対応する種類**：床・天井（`face=floor`・`ceiling`）の全種類のボタンとレバーの `facing`。壁のものは BE にも向きが残る。

- 向きは、保存された地形、`setblock`、`fill`、`clone`、`place template`、`LOAD` のストラクチャーブロックで置いたときに覚える。`clone` の移動と、構造物の回転・反転にも従い、再起動の後も残る。
- 覚えるのは、作品のコマンドが `facing` を条件に書いた種類だけ。それを置くか写すコマンドブロックは、チェーンごとランタイムで動かす。動かせなければ警告 `CMD_FACING_UNTRACKED` を出す。
- プレイヤーが置いた・壊した、爆発で壊れたときは忘れる。向きがわからないブロックの条件は `if` も `unless` も失敗し、`fill … replace` と `clone … filtered` は範囲に1つでもあれば何も書かずに失敗する。
- BE のコンソールのコマンドや、BE 側に直接書いたスクリプトで置いたものは追えない。前に覚えた向きで判定することがある。
- ブロックタグ（`#buttons[facing=…]`）、`if blocks`、マクロの引数で渡した条件だけに `facing` が出る種類は覚えない。predicate の location の条件は変換時に未対応にする。

**対応しない種類**（主なもの。変換に使う対応表で、違う状態が BE の同じブロックになるもの）：

| ブロック | 状態 |
| --- | --- |
| ドア、フェンスゲート、トラップドアなど | `powered` |
| シュルカーボックス | `facing` |
| 葉 | `distance` |
| チェスト、トラップチェスト、銅のチェスト | `type` |
| 頭 | `powered`・`rotation` |
| キノコブロックと柄の6面 | BE の模様で表せない組み合わせ |
| スカルクセンサー、調律されたスカルクセンサー、的 | `power` |
| 草ブロック、ポドゾル、菌糸 | `snowy` |
| 焚き火、魂の焚き火 | `signal_fire` |
| 動いているピストン | `facing`・`type` |
| 竹、マングローブの芽 | `stage` |
| 銅のゴーレム像 | `copper_golem_pose` |
| 飾り壺、ジュークボックス、ツタ | `cracked`、`has_record`、`up` |
| 音符ブロック、テストブロック | `note`・`instrument`、`mode` |

**ピストンの頭の `short`**：BE の頭は、いつも `short=false` とみなす。

- Java では、ピストンの伸縮の間も `short=true` はコマンドから見えない（[実測](../findings/35-execute-if-unless-の条件-377/07-ピストンの頭の-short-1414.md)）。`short=false` を名指しする条件は、書かない条件と同じ結果になる。
- `short=true` になるのは、作品のコマンドや構造物が `short=true` の頭を置いたときだけ。BE では、その頭も `short=false` と判定するので、Java と結果が違う。
- `short=true` を名指しする `if` はいつも失敗し、`unless` は読み込み済みの位置でいつも成立する。変換レポートは下の警告を出す。`fill … replace` と `clone … filtered` の `short=true` は未対応として報告する。

書見台の `has_book` も BE の状態にはないが、ランタイムが中身から読んで判定する。

**ピストンの台の `extended`**：BE の状態にはないが、ランタイムがピストンの部品から読んで判定する（[実測](../findings/35-execute-if-unless-の条件-377/08-ピストンの台の-extended-1421.md)）。

- 対応するのは、`if|unless block` の ID（`piston[extended=true]`）とブロックタグ（`#…[extended=true]`）の条件。この条件を書いたコマンドブロックは、チェーンごとランタイムで動かす。
- 伸び始めから `extended=true` になる。縮む途中の 2 tick は、Java と同じくピストンではないものとして扱い、`extended` のどちらの値の `if` も失敗し、`unless` は成立する。
- BE のコマンドのまま動くチェーンの `if block … piston`（`extended` なし）は、縮む途中も成立する。
- `fill … replace` と `clone … filtered` の `extended` は未対応として報告する。predicate の location の条件も、変換時に未対応にする。

`if|unless block` の行には、変換レポートが状態の名前つきで警告 `DP_BLOCK_STATE_LOST`（関数）・`CHAIN_BLOCK_STATE_LOST`（コマンドブロック）・`SIGN_CLICK_BLOCK_STATE_LOST`（看板）を出す。`fill … replace` と `clone … filtered` の行は未対応として報告する。

## スコアの評価基準

<!-- generated:score-criteria -->

対応する評価基準：`dummy`、`trigger`、`deathCount`、`minecraft.custom:minecraft.deaths`、`minecraft.custom:minecraft.leave_game`、`minecraft.custom:minecraft.play_time`、`minecraft.custom:minecraft.sneak_time`、`minecraft.used:minecraft.carrot_on_a_stick`、`minecraft.used:minecraft.warped_fungus_on_a_stick`、`minecraft.used:minecraft.iron_pickaxe`、`minecraft.used:minecraft.stone_pickaxe`、`minecraft.mined:minecraft.<ブロック>`（下の表のブロックを除く）

<!-- /generated -->

`health`・`food`・`level` などプレイヤーの状態を映す基準と、ほかの統計は未対応。

`minecraft.mined:minecraft.<ブロック>` は、サバイバルかアドベンチャーのプレイヤーがブロックを壊した回数を数える。

- Java と同じく、そのブロックに合う道具を手に持って壊したときだけ数える。凝灰岩レンガならツルハシが要り、素手では数えない。道具の対応は Java 26.3 で全ブロックを測った表（`packages/core/src/runtime/mined-tools.ts`）による。アイテムの `tool` 成分で変えた道具の性質は反映しない。
- クリエイティブで壊した分と、`setblock`・`fill` などコマンドで壊した分は数えない。
- 次のブロックは、BE では壊した後にどの Java のブロックだったかを区別できないため、未対応にする。

| 未対応のブロック | 区別できない理由 |
| --- | --- |
| `<色>_bed`（`straw_bed` は対応する）、`<色>_banner`、`<色>_wall_banner` | 色がブロックの状態にない |
| `flower_pot`、`potted_<植物>` | 植えた植物がブロックの状態にない |
| `kelp`・`kelp_plant`、`cave_vines`・`cave_vines_plant`、`twisting_vines`・`twisting_vines_plant`、`weeping_vines`・`weeping_vines_plant` | 先端と茎が BE では同じブロックになる |

`dragon_egg` も未対応にする。叩くと別の場所へ移り、Java でも数えるかどうかが毎回変わるため。

Java 26.3 にないブロックの名前（改名前の `grass` など）も未対応にする。

ワールドに保存済みの目的変数も同じ基準で調べる。未対応の基準は `dummy` として値だけを移し、警告 `SCORE_CRITERION_UNSUPPORTED` を出す。ハート表示などの `RenderType` は数値で表示し、警告 `SCORE_RENDER_TYPE_UNSUPPORTED` を出す。

## ゲームルール

`gamerule` は、BE に相当するルールだけ受け付ける。

### 受け付けるルール

<!-- generated:gamerules -->

| Java 26.3 の名前 | 旧名 | BE の名前 | 範囲 |
| --- | --- | --- | --- |
| `advance_time` | `doDaylightCycle` | `doDaylightCycle` | — |
| `advance_weather` | `doWeatherCycle` | `doWeatherCycle` | — |
| `block_drops` | `doTileDrops` | `doTileDrops` | — |
| `command_block_output` | `commandBlockOutput` | `commandBlockOutput` | — |
| `command_blocks_work` | `commandBlocksEnabled` | `commandBlocksEnabled` | — |
| `drowning_damage` | `drowningDamage` | `drowningDamage` | — |
| `entity_drops` | `doEntityDrops` | `doEntityDrops` | — |
| `fall_damage` | `fallDamage` | `fallDamage` | — |
| `fire_damage` | `fireDamage` | `fireDamage` | — |
| `freeze_damage` | `freezeDamage` | `freezeDamage` | — |
| `immediate_respawn` | `doImmediateRespawn` | `doImmediateRespawn` | — |
| `keep_inventory` | `keepInventory` | `keepInventory` | — |
| `limited_crafting` | `doLimitedCrafting` | `doLimitedCrafting` | — |
| `locator_bar` | `locatorBar` | `playerWaypoints` | — |
| `mob_drops` | `doMobLoot` | `doMobLoot` | — |
| `mob_griefing` | `mobGriefing` | `mobGriefing` | — |
| `natural_health_regeneration` | `naturalRegeneration` | `naturalRegeneration` | — |
| `players_sleeping_percentage` | `playersSleepingPercentage` | `playersSleepingPercentage` | -2147483648〜2147483647 |
| `projectiles_can_break_blocks` | `projectilesCanBreakBlocks` | `projectilesCanBreakBlocks` | — |
| `pvp` | `pvp` | `pvp` | — |
| `random_tick_speed` | `randomTickSpeed` | `randomTickSpeed` | 0〜4096 |
| `respawn_radius` | `spawnRadius` | `spawnRadius` | 0〜128 |
| `send_command_feedback` | `sendCommandFeedback` | `sendCommandFeedback` | — |
| `show_death_messages` | `showDeathMessages` | `showDeathMessages` | — |
| `spawn_mobs` | `doMobSpawning` | `doMobSpawning` | — |
| `spawn_phantoms` | `doInsomnia` | `doInsomnia` | — |
| `tnt_explodes` | `tntExplodes` | `tntExplodes` | — |
| `tnt_explosion_drop_decay` | `tntExplosionDropDecay` | `tntExplosionDropDecay` | — |

<!-- /generated -->

### 受け付けないルール

保存済みのワールドでは、値が Java の既定値と違うときだけ警告する（`GAME_RULE_UNSUPPORTED`）。
`fire_spread_radius_around_player` は、`0` と `128` だけを BE の `doFireTick`（`false`・`true`）に移す。
次の表にない旧ルール `spawnChunkRadius`（Java 1.20.5〜1.21.8、既定値 `2`）も、常に読み込むスポーンチャンクの範囲の設定が BE にないため受け付けない。

<!-- generated:gamerules-unsupported -->

| Java 26.3 の名前 | 旧名 | Java の既定値 | 理由 |
| --- | --- | --- | --- |
| `allow_entering_nether_using_portals` | `allowEnteringNetherUsingPortals` | `true` | BE にポータルでのネザーへの移動だけを止める設定がなく、ネザーポータルに入ると移動する |
| `block_explosion_drop_decay` | `blockExplosionDropDecay` | `true` | BE で爆発のドロップの減り方を変えられるのは TNT だけで、ベッドなどブロックの爆発の設定がない |
| `elytra_movement_check` | `disableElytraMovementCheck` | `true` | エリトラの移動速度の検査（不正対策）に対応する設定が BE にない |
| `ender_pearls_vanish_on_death` | `enderPearlsVanishOnDeath` | `true` | 投げた人が死んだときにエンダーパールを残すかの設定が BE にない |
| `fire_spread_radius_around_player` | `allowFireTicksAwayFromPlayer` | `128` | Java の火の延焼距離に対応する設定が BE にない（BE が設定できるのは延焼のオン・オフで、0 をオフ、既定値の 128 をオンとして扱う） |
| `forgive_dead_players` | `forgiveDeadPlayers` | `true` | 怒った中立モブが、倒したプレイヤーへの怒りを解くかの設定が BE にない |
| `global_sound_events` | `globalSoundEvents` | `true` | ボスの出現音などを全員に聞かせるかの設定が BE にない |
| `lava_source_conversion` | `lavaSourceConversion` | `false` | 流れる溶岩を溶岩源にする設定が BE にない |
| `log_admin_commands` | `logAdminCommands` | `true` | 管理者のコマンドを Java サーバーのログに書くかの設定で、BE に対応する設定がない。遊びには影響しない |
| `max_block_modifications` | `commandModificationBlockLimit` | `32768` | BE の上限は 32768 ブロックで変えられない。ランタイムはこの値を保持し、それ以下の fill を分割して実行する。32768 を超える clone と、fill の hollow・outline は実行できない。32768 より小さい値は、BE のコマンドブロックに残る fill・clone に効かない |
| `max_command_forks` | `maxCommandForkCount` | `65536` | execute の分岐数の上限に対応する設定が BE にない。ランタイムは別に 1 回の実行の分岐数を制限する |
| `max_command_sequence_length` | `maxCommandChainLength` | `65536` | Java はコマンド実行系列ごとの処理数を制限するが、BE の maxCommandChainLength は tick ごとの連鎖コマンド数を制限する。ランタイムは別に 1 回の実行の命令数を制限する |
| `max_entity_cramming` | `maxEntityCramming` | `24` | BE にエンティティの詰め込みによるダメージがなく、上限を設定できない |
| `max_minecart_speed` | `minecartMaxSpeed` | `8` | トロッコの最高速度の設定が BE にない |
| `max_snow_accumulation_height` | `snowAccumulationHeight` | `1` | 降雪で積もる雪の高さの設定が BE にない |
| `mob_explosion_drop_decay` | `mobExplosionDropDecay` | `true` | BE で爆発のドロップの減り方を変えられるのは TNT だけで、モブの爆発の設定がない |
| `player_movement_check` | `disablePlayerMovementCheck` | `true` | プレイヤーの移動速度の検査（不正対策）に対応する設定が BE にない |
| `players_nether_portal_creative_delay` | `playersNetherPortalCreativeDelay` | `0` | クリエイティブでポータルに入ってから移動するまでの時間の設定が BE にない |
| `players_nether_portal_default_delay` | `playersNetherPortalDefaultDelay` | `80` | ポータルに入ってから移動するまでの時間の設定が BE にない |
| `raids` | `disableRaids` | `true` | 襲撃を止める設定が BE にない。不吉な予感を持つプレイヤーが村に入ると襲撃が起き得る |
| `reduced_debug_info` | `reducedDebugInfo` | `false` | Java のデバッグ画面（F3）の情報を減らす設定で、BE にはデバッグ画面がない |
| `show_advancement_messages` | `announceAdvancements` | `true` | BE では進捗の達成をチャットに知らせない |
| `spawn_monsters` | `spawnMonsters` | `true` | BE の設定はモブ全体に作用する。敵対モブだけに絞るルールが BE にない |
| `spawn_patrols` | `doPatrolSpawning` | `true` | 略奪隊の発生だけを止める設定が BE にない |
| `spawn_wandering_traders` | `doTraderSpawning` | `true` | 行商人の発生だけを止める設定が BE にない |
| `spawn_wardens` | `doWardenSpawning` | `true` | ウォーデンの発生だけを止める設定が BE にない。スカルクシュリーカーから現れ得る |
| `spawner_blocks_work` | `spawnerBlocksEnabled` | `true` | スポナーを止める設定が BE にない |
| `spectators_generate_chunks` | `spectatorsGenerateChunks` | `true` | スペクテイターがチャンクを生成するかの設定が BE にない |
| `spread_vines` | `doVinesSpread` | `true` | ツタの広がりだけを止める設定が BE にない。ランダムティックが動いていればツタが伸びる |
| `universal_anger` | `universalAnger` | `false` | 怒った中立モブが近くのプレイヤー全員を襲う設定が BE にない |
| `water_source_conversion` | `waterSourceConversion` | `true` | 流れる水を水源にしない設定が BE にない |

<!-- /generated -->

## コマンドごとの形

どの形も受け付けないコマンドは[コマンド一覧](#コマンド一覧)にだけ載せる。

<!-- generated:command-forms -->

### advancement

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `advancement (grant\|revoke) <targets> …` | ○ | ランタイム |

### attribute

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `attribute <target> <attribute> (base\|get\|modifier) …` | ○ | ランタイム |

### bossbar

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `bossbar …` | ○ | ランタイム |

### clear

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `clear` | ○ | BE コマンド |
| `clear <targets>` | ○ | BE コマンド |
| `clear <targets> <item> …` | △ | 受け付けない値の例: `#minecraft:logs`。受け付けない理由: このアイテム・条件・修飾子に未対応。`execute store result` と `return run` が読む除去数・所持数（上限 0）は Java と同じ。カーソルと 2x2 クラフト欄のアイテムは数えない |

### clone

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `clone <begin> <end> <destination>` | ○ | BE コマンド。範囲の大きさが実行時に決まり、32768 ブロックを超えると BE の clone は失敗する |
| `clone <begin> <end> <destination> filtered <filter>` | △ | 受け付けない値の例: `#minecraft:logs`。受け付けない理由: ブロックタグ #minecraft:logs は BE のコマンド1個に書けない |
| `clone <begin> <end> <destination> filtered <filter> (force\|normal)` | △ | 受け付けない値の例: `#minecraft:logs`。受け付けない理由: ブロックタグ #minecraft:logs は BE のコマンド1個に書けない |
| `clone <begin> <end> <destination> filtered <filter> move` | △ | 受け付ける値の例: `~ ~ ~`。受け付けない理由: BE の clone move はコピー元とコピー先が重なると移動しない。重なる領域の移動は変換できない |
| `clone <begin> <end> <destination> masked` | ○ | BE コマンド。Java の clone filtered・masked はコピー元とコピー先が重なると失敗するが、BE は写す。実行時に領域が重ならないことを確認する必要がある。範囲の大きさが実行時に決まり、32768 ブロックを超えると BE の clone は失敗する |
| `clone <begin> <end> <destination> masked force` | ○ | BE コマンド。範囲の大きさが実行時に決まり、32768 ブロックを超えると BE の clone は失敗する |
| `clone <begin> <end> <destination> masked move` | △ | 受け付ける値の例: `~ ~ ~`。受け付けない理由: BE の clone move はコピー元とコピー先が重なると移動しない。重なる領域の移動は変換できない |
| `clone <begin> <end> <destination> masked normal` | ○ | BE コマンド。Java の clone filtered・masked はコピー元とコピー先が重なると失敗するが、BE は写す。実行時に領域が重ならないことを確認する必要がある。範囲の大きさが実行時に決まり、32768 ブロックを超えると BE の clone は失敗する |
| `clone <begin> <end> <destination> replace` | ○ | BE コマンド。範囲の大きさが実行時に決まり、32768 ブロックを超えると BE の clone は失敗する |
| `clone <begin> <end> <destination> replace (force\|normal)` | ○ | BE コマンド。範囲の大きさが実行時に決まり、32768 ブロックを超えると BE の clone は失敗する |
| `clone <begin> <end> <destination> replace move` | △ | 受け付ける値の例: `~ ~ ~`。受け付けない理由: BE の clone move はコピー元とコピー先が重なると移動しない。重なる領域の移動は変換できない |
| `clone <begin> <end> <destination> strict …` | × | clone の strict（隣接ブロックの更新抑止）は BE にない。通常配置への置換は更新を起こすため変換できない |
| `clone <begin> <end> to <targetDimension> <destination> …` | × | clone のディメンション指定は BE にない。execute in ではコピー元とコピー先を別々のディメンションにできない |
| `clone from <sourceDimension> <begin> <end> …` | × | clone のディメンション指定は BE にない。execute in ではコピー元とコピー先を別々のディメンションにできない |

### damage

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `damage <target> <amount> …` | ○ | ランタイム |

### data

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `data get block <target>` | × | このブロック NBT に未対応 |
| `data get block <target> <path> …` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data get entity <target>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data get entity <target> <path> …` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data get storage <target> …` | ○ | ランタイム |
| `data merge block <target> <nbt>` | △ | 受け付けない値の例: `{Tags:["a"]}`、`{Health:1f}`。受け付けない理由: このブロック NBT に未対応 |
| `data merge entity <target> <nbt>` | △ | 受け付けない値の例: `{Items:[]}`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data merge storage <target> <nbt>` | ○ | ランタイム |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) compute …` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) from block <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) from block <source> <sourcePath>` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) from entity <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) from entity <source> <sourcePath>` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`、`Pos[0]`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) from storage <source> …` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) string block <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) string block <source> <sourcePath> …` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) string entity <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) string entity <source> <sourcePath> …` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`、`Pos[0]`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) string storage <source> …` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> (append\|merge\|prepend\|set) value <value>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> compute …` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> from block <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> from block <source> <sourcePath>` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> from entity <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> from entity <source> <sourcePath>` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`、`Pos[0]`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> from storage <source> …` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> string block <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> string block <source> <sourcePath> …` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> string entity <source>` | × | このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> string entity <source> <sourcePath> …` | △ | 受け付ける値の例: `~ ~ ~`、`Items[0].count`、`Pos[0]`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> string storage <source> …` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify block <target> <targetPath> insert <index> value <value>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) compute …` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) from block <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) from block <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`、`~ ~ ~`、`Items[0].count`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) from (entity\|storage) <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) from (entity\|storage) <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) string block <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) string block <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`、`~ ~ ~`、`Items[0].count`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) string (entity\|storage) <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) string (entity\|storage) <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> (append\|merge\|prepend) value <value>` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> compute …` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> from block <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> from block <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`、`~ ~ ~`、`Items[0].count`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> from (entity\|storage) <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> from (entity\|storage) <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> string block <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> string block <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`、`~ ~ ~`、`Items[0].count`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> string (entity\|storage) <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> string (entity\|storage) <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> insert <index> value <value>` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set compute …` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set from block <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set from block <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`、`~ ~ ~`、`Items[0].count`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set from entity <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set from entity <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set from storage <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set from storage <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set string block <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set string block <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`、`~ ~ ~`、`Items[0].count`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set string entity <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set string entity <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set string storage <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set string storage <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify entity <target> <targetPath> set value <value>` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) compute …` | × | compute（数値プロバイダー）に未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) from block <source>` | × | このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) from block <source> <sourcePath>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) from entity <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) from entity <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) from storage <source> …` | ○ | ランタイム |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) string block <source>` | × | このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) string block <source> <sourcePath> …` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) string entity <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) string entity <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) string storage <source> …` | ○ | ランタイム |
| `data modify storage <target> <targetPath> (append\|merge\|prepend\|set) value <value>` | ○ | ランタイム |
| `data modify storage <target> <targetPath> insert <index> compute …` | × | compute（数値プロバイダー）に未対応 |
| `data modify storage <target> <targetPath> insert <index> from block <source>` | × | このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> insert <index> from block <source> <sourcePath>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> insert <index> from entity <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> insert <index> from entity <source> <sourcePath>` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> insert <index> from storage <source> …` | ○ | ランタイム |
| `data modify storage <target> <targetPath> insert <index> string block <source>` | × | このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> insert <index> string block <source> <sourcePath> …` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data modify storage <target> <targetPath> insert <index> string entity <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> insert <index> string entity <source> <sourcePath> …` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data modify storage <target> <targetPath> insert <index> string storage <source> …` | ○ | ランタイム |
| `data modify storage <target> <targetPath> insert <index> value <value>` | ○ | ランタイム |
| `data remove block <target> <path>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `data remove entity <target> <path>` | △ | 受け付ける値の例: `Tags`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `data remove storage <target> <path>` | ○ | ランタイム |

### difficulty

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `difficulty` | × | BE の difficulty は難易度を指定する必要がある |
| `difficulty (easy\|hard\|normal\|peaceful)` | ○ | BE コマンド |

### effect

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `effect clear` | ○ | BE コマンド |
| `effect clear <targets>` | ○ | BE コマンド |
| `effect clear <targets> <effect>` | △ | 受け付けない値の例: `minecraft:luck`。受け付けない理由: BE の effect コマンドに対応するステータス効果がない: minecraft:luck |
| `effect give <targets> <effect> …` | △ | 受け付けない値の例: `minecraft:luck`。受け付けない理由: BE の effect コマンドに対応するステータス効果がない: minecraft:luck |

### experience

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `experience …` | ○ | ランタイム |

### fill

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `fill <from> <to> <block>` | △ | 受け付けない値の例: `minecraft:chest{Items:[]}`、`minecraft:jukebox{RecordItem:{}}`。受け付けない理由: このブロック NBT に未対応 |
| `fill <from> <to> <block> (destroy\|hollow\|keep\|outline)` | △ | 受け付けない値の例: `minecraft:chest{Items:[]}`、`minecraft:jukebox{RecordItem:{}}`。受け付けない理由: このブロック NBT に未対応。`hollow` と `outline` は 32,768 ブロックまでで、変更数を読むと 1 になる。`destroy` と `keep` は 32,768 ブロックを超えるとランタイムが分割して実行する |
| `fill <from> <to> <block> replace` | △ | 受け付けない値の例: `minecraft:chest{Items:[]}`、`minecraft:jukebox{RecordItem:{}}`。受け付けない理由: このブロック NBT に未対応 |
| `fill <from> <to> <block> replace <filter>` | △ | 受け付けない値の例: `minecraft:chest{Items:[]}`、`minecraft:jukebox{RecordItem:{}}`。受け付けない理由: このブロック NBT に未対応／ブロックタグ #minecraft:logs は BE のコマンド1個に書けない。条件が複数の BE の ID に分かれるブロック（`light`、ハーフブロックなど）とブロックタグ（`#<タグ>`）は、ランタイムが ID ごとに `fill` を実行する。`execute store result` と `return run` が読む変更数は Java と同じ |
| `fill <from> <to> <block> replace <filter> destroy` | × | fill の replace と destroy の組み合わせは BE にない |
| `fill <from> <to> <block> replace <filter> hollow` | × | fill の replace と hollow の組み合わせは BE にない |
| `fill <from> <to> <block> replace <filter> outline` | × | fill の replace と outline の組み合わせは BE にない |
| `fill <from> <to> <block> replace <filter> strict` | × | fill の strict（隣接ブロックの更新抑止）は BE にない。通常配置への置換は更新を起こすため変換できない |
| `fill <from> <to> <block> strict` | × | fill の strict（隣接ブロックの更新抑止）は BE にない。通常配置への置換は更新を起こすため変換できない |

### forceload

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `forceload add <from> …` | △ | 受け付けない値の例: `~ ~`。受け付けない理由: 相対座標の forceload は領域名を静的に決められない。1 回 100 チャンク未満、全体で 10 領域まで |
| `forceload query …` | × | forceload query は tickingarea で照会できない |
| `forceload remove all` | ○ | BE コマンド。remove_all は変換器以外の tickingarea も削除する |
| `forceload remove <from> …` | △ | 受け付けない値の例: `~ ~`。受け付けない理由: 相対座標の forceload は領域名を静的に決められない |

### function

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `function <name>` | ○ | ランタイム |
| `function <name> <arguments>` | ○ | ランタイム |
| `function <name> with block <source>` | × | ブロックの NBT 全体はマクロの引数にできない |
| `function <name> with block <source> <path>` | △ | 受け付ける値の例: `Items[0].count`。受け付けない理由: このブロック NBT に未対応 |
| `function <name> with entity <source>` | × | エンティティの NBT のこの読み書きに未対応 |
| `function <name> with entity <source> <path>` | △ | 受け付ける値の例: `Tags`、`Pos[0]`。受け付けない理由: エンティティの NBT のこの読み書きに未対応 |
| `function <name> with storage <source> …` | ○ | ランタイム |

### gamemode

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `gamemode <gamemode> …` | ○ | BE コマンド |

### give

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `give <targets> <item> …` | △ | 受け付けない値の例: `minecraft:stone[entity_data={id:"pig"}]`。受け付けない理由: このアイテム・条件・修飾子に未対応 |

### item

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `item (fill\|override) (block\|entity) <target> <slots> …` | × | このアイテム・条件・修飾子に未対応 |
| `item modify (block\|entity) <target> <slots> <modifier>` | × | このアイテム・条件・修飾子に未対応 |
| `item replace (block\|entity) <target> <slots> from (block\|entity) <source> <sourceSlots>` | ○ | ランタイム |
| `item replace (block\|entity) <target> <slots> from (block\|entity) <source> <sourceSlots> <modifier>` | × | このアイテム・条件・修飾子に未対応 |
| `item replace (block\|entity) <target> <slots> with <item> …` | △ | 受け付けない値の例: `minecraft:stone[entity_data={id:"pig"}]`。受け付けない理由: このアイテム・条件・修飾子に未対応 |

### kill

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `kill …` | ○ | BE コマンド |

### loot

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `loot give <players> fish <loot_table> <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot give <players> kill <target>` | × | ランタイムにも BE コマンドにも実装がない |
| `loot give <players> loot <loot_table>` | ○ | ランタイム |
| `loot give <players> mine <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot (insert\|spawn) <targetPos> fish <loot_table> <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot (insert\|spawn) <targetPos> kill <target>` | × | ランタイムにも BE コマンドにも実装がない |
| `loot (insert\|spawn) <targetPos> loot <loot_table>` | ○ | ランタイム |
| `loot (insert\|spawn) <targetPos> mine <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace block <targetPos> <slot> <count> fish <loot_table> <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace block <targetPos> <slot> <count> kill <target>` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace block <targetPos> <slot> <count> loot <loot_table>` | ○ | ランタイム |
| `loot replace block <targetPos> <slot> <count> mine <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace block <targetPos> <slot> fish <loot_table> <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace block <targetPos> <slot> kill <target>` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace block <targetPos> <slot> loot <loot_table>` | ○ | ランタイム |
| `loot replace block <targetPos> <slot> mine <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace entity <entities> <slot> <count> fish <loot_table> <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace entity <entities> <slot> <count> kill <target>` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace entity <entities> <slot> <count> loot <loot_table>` | ○ | ランタイム |
| `loot replace entity <entities> <slot> <count> mine <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace entity <entities> <slot> fish <loot_table> <pos> …` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace entity <entities> <slot> kill <target>` | × | ランタイムにも BE コマンドにも実装がない |
| `loot replace entity <entities> <slot> loot <loot_table>` | ○ | ランタイム |
| `loot replace entity <entities> <slot> mine <pos> …` | × | ランタイムにも BE コマンドにも実装がない |

### particle

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `particle <name>` | △ | 受け付けない値の例: `minecraft:dust{color:[1,0,0],scale:1}`。受け付けない理由: BE に対応のないパーティクル |
| `particle <name> <pos>` | △ | 受け付けない値の例: `minecraft:dust{color:[1,0,0],scale:1}`。受け付けない理由: BE に対応のないパーティクル |
| `particle <name> <pos> <delta> <speed> <count>` | △ | 受け付けない値の例: `minecraft:dust{color:[1,0,0],scale:1}`、`1 1 1`、`1`、`5`。受け付けない理由: BE に対応のないパーティクル／BE の particle で指定できない引数：拡散・方向（delta）／BE の particle で指定できない引数：速度（speed）／BE の particle で指定できない引数：個数（count=5） |
| `particle <name> <pos> <delta> <speed> <count> force` | × | BE の particle で指定できない引数：表示範囲（force）／BE に対応のないパーティクル／BE の particle で指定できない引数：拡散・方向（delta）、表示範囲（force）／BE の particle で指定できない引数：速度（speed）、表示範囲（force）／BE の particle で指定できない引数：個数（count=5）、表示範囲（force） |
| `particle <name> <pos> <delta> <speed> <count> force <viewers>` | × | BE の particle で指定できない引数：表示範囲（force）、表示対象（viewers）／BE に対応のないパーティクル／BE の particle で指定できない引数：拡散・方向（delta）、表示範囲（force）、表示対象（viewers）／BE の particle で指定できない引数：速度（speed）、表示範囲（force）、表示対象（viewers）／BE の particle で指定できない引数：個数（count=5）、表示範囲（force）、表示対象（viewers） |
| `particle <name> <pos> <delta> <speed> <count> normal` | △ | 受け付けない値の例: `minecraft:dust{color:[1,0,0],scale:1}`、`1 1 1`、`1`、`5`。受け付けない理由: BE に対応のないパーティクル／BE の particle で指定できない引数：拡散・方向（delta）／BE の particle で指定できない引数：速度（speed）／BE の particle で指定できない引数：個数（count=5） |
| `particle <name> <pos> <delta> <speed> <count> normal <viewers>` | × | BE の particle で指定できない引数：表示対象（viewers）／BE に対応のないパーティクル／BE の particle で指定できない引数：拡散・方向（delta）、表示対象（viewers）／BE の particle で指定できない引数：速度（speed）、表示対象（viewers）／BE の particle で指定できない引数：個数（count=5）、表示対象（viewers） |

### place

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `place feature <feature> …` | × | place template 以外の place は未対応 |
| `place jigsaw <pool> <target> <max_depth> …` | × | place template 以外の place は未対応 |
| `place structure <structure> …` | × | place template 以外の place は未対応 |
| `place template <template>` | △ | 変換可能なデータパック構造物が必要。BE の structure load に委譲 |
| `place template <template> <pos>` | △ | 変換可能なデータパック構造物が必要。BE の structure load に委譲 |
| `place template <template> <pos> <rotation>` | △ | 変換可能なデータパック構造物が必要。BE の structure load に委譲 |
| `place template <template> <pos> <rotation> <mirror>` | △ | 変換可能なデータパック構造物が必要。BE の structure load に委譲 |
| `place template <template> <pos> <rotation> <mirror> <integrity>` | △ | 変換可能なデータパック構造物が必要。BE の structure load に委譲。受け付けない理由: integrity < 1.0 のランダムなブロック欠落は未対応 |
| `place template <template> <pos> <rotation> <mirror> <integrity> <seed>` | △ | 変換可能なデータパック構造物が必要。BE の structure load に委譲。受け付けない理由: integrity < 1.0 のランダムなブロック欠落は未対応 |
| `place template <template> <pos> <rotation> <mirror> <integrity> <seed> strict` | × | place template の strict は未対応／integrity < 1.0 のランダムなブロック欠落は未対応 |

### playsound

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `playsound <sound> …` | ○ | BE コマンド。BE の playsound では Java のサウンドカテゴリを指定できない。対応する音や、音量・ピッチ・距離による聞こえ方は版によって変わり得る |

### random

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `random reset *` | ○ | ランタイム。何もせず成功し、結果は常に 0（Java は消した乱数列の数） |
| `random reset * <seed> …` | × | ランタイムにも BE コマンドにも実装がない |
| `random reset <sequence> …` | × | ランタイムにも BE コマンドにも実装がない |
| `random (roll\|value) <range>` | ○ | ランタイム。値の並びは Java と違う。`roll` は英語の文を全員のチャットに出す。`value` は実行者への表示を出さない |
| `random (roll\|value) <range> <sequence>` | × | ランタイムにも BE コマンドにも実装がない |

### recipe

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `recipe give <targets> *` | ○ | BE コマンド。recipe の * は、レシピの解放状態が変わらなくても BE では成功する（Java は失敗する） |
| `recipe give <targets> <recipe>` | △ | 受け付けない値の例: `a:b`。受け付けない理由: recipe give a:b: データパックのレシピは BE に移していない。プレイヤーはレシピを覚えず、このレシピで作れない |
| `recipe take <targets> *` | ○ | BE コマンド。recipe の * は、レシピの解放状態が変わらなくても BE では成功する（Java は失敗する） |
| `recipe take <targets> <recipe>` | △ | 受け付けない値の例: `a:b`。受け付けない理由: recipe take a:b: データパックのレシピは BE に移していない。行は失敗するが、プレイヤーがレシピを覚えていない状態は同じ |

### return

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `return (fail\|<value>)` | ○ | ランタイム |

### rotate

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `rotate <target> …` | ○ | ランタイム |

### say

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `say <message>` | ○ | BE コマンド |

### schedule

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `schedule …` | ○ | ランタイム |

### scoreboard

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `scoreboard objectives add <objective> <criteria>` | △ | 受け付けない値の例: `minecraft.mined:minecraft.red_bed`、`health`。受け付けない理由: この評価基準・数値書式に未対応 |
| `scoreboard objectives add <objective> <criteria> <displayName>` | △ | 受け付けない値の例: `minecraft.mined:minecraft.red_bed`、`health`、`{storage:"a:b",nbt:"c"}`。受け付けない理由: この評価基準・数値書式に未対応／スコアボードの表示設定のこの形に未対応 |
| `scoreboard objectives list` | × | スコアボードの表示設定のこの形に未対応 |
| `scoreboard objectives modify <objective> displayautoupdate <value>` | × | スコアボードの表示設定のこの形に未対応 |
| `scoreboard objectives modify <objective> displayname <displayName>` | △ | 受け付けない値の例: `{storage:"a:b",nbt:"c"}`。受け付けない理由: スコアボードの表示設定のこの形に未対応 |
| `scoreboard objectives modify <objective> numberformat …` | × | この評価基準・数値書式に未対応 |
| `scoreboard objectives modify <objective> rendertype (hearts\|integer)` | × | スコアボードの表示設定のこの形に未対応 |
| `scoreboard objectives remove <objective>` | ○ | ランタイム |
| `scoreboard objectives setdisplay <slot> …` | △ | 受け付けない値の例: `sidebar.team.red`。受け付けない理由: スコアボードの表示設定のこの形に未対応 |
| `scoreboard players (add\|remove\|set) <targets> <objective> <score>` | ○ | ランタイム |
| `scoreboard players display name <targets> <objective>` | ○ | ランタイム |
| `scoreboard players display name <targets> <objective> <name>` | △ | 受け付けない値の例: `{storage:"a:b",nbt:"c"}`。受け付けない理由: スコアボードの表示設定のこの形に未対応 |
| `scoreboard players display numberformat <targets> <objective> …` | × | スコアボードの表示設定のこの形に未対応 |
| `scoreboard players enable <targets> <objective>` | ○ | ランタイム |
| `scoreboard players get <target> <objective>` | ○ | ランタイム |
| `scoreboard players list …` | × | スコアボードのこの形に未対応 |
| `scoreboard players operation <targets> <targetObjective> <operation> <source> <sourceObjective>` | ○ | ランタイム |
| `scoreboard players reset <targets> …` | ○ | ランタイム |

### setblock

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `setblock <pos> <block>` | △ | 受け付けない値の例: `minecraft:jukebox{RecordItem:{}}`。受け付けない理由: このブロック NBT に未対応。NBT 付きで置けるのは、文のある看板、本を載せた書見台、`Items` を持つ容器だけ |
| `setblock <pos> <block> (destroy\|keep\|replace)` | △ | 受け付けない値の例: `minecraft:jukebox{RecordItem:{}}`。受け付けない理由: このブロック NBT に未対応 |
| `setblock <pos> <block> strict` | × | setblock の strict（隣接ブロックの更新抑止）は BE にない。通常配置への置換は更新を起こすため変換できない |

### setworldspawn

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `setworldspawn` | ○ | BE コマンド |
| `setworldspawn <pos>` | ○ | BE コマンド |
| `setworldspawn <pos> <rotation>` | ○ | BE コマンド。BE の spawnpoint/setworldspawn はリスポーン時の向きを指定できないため、Java の向きを落とした |

### spawnpoint

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `spawnpoint` | ○ | BE コマンド |
| `spawnpoint <targets>` | ○ | BE コマンド |
| `spawnpoint <targets> <pos>` | ○ | BE コマンド |
| `spawnpoint <targets> <pos> <rotation>` | ○ | BE コマンド。BE の spawnpoint/setworldspawn はリスポーン時の向きを指定できないため、Java の向きを落とした |

### spectate

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `spectate …` | ○ | ランタイム |

### summon

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `summon <entity> …` | △ | 受け付けない値の例: `minecraft:illusioner`。受け付けない理由: この種類を召喚できない。NBT のキーごとの扱いは[エンティティと NBT](entities.md#召喚と保存エンティティの初期状態) |

### tag

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `tag <targets> …` | ○ | BE コマンド |

### teleport

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `teleport …` | ○ | BE コマンド |

### tellraw

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `tellraw <targets> <message>` | ○ | 値によりランタイムまたは BE コマンド |

### time

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `time add <time>` | ○ | BE コマンド |
| `time of <clock> …` | × | BE に直接対応する時刻の操作がない |
| `time (pause\|resume)` | × | BE に直接対応する時刻の操作がない |
| `time query gametime` | ○ | ランタイム |
| `time query time` | ○ | BE コマンド |
| `time query <timeline> …` | × | BE に直接対応する時刻の操作がない |
| `time rate <rate>` | × | BE に直接対応する時刻の操作がない |
| `time set <time>` | ○ | BE コマンド |
| `time set <timemarker>` | △ | 受け付ける値の例: `minecraft:day`。受け付けない理由: BE に直接対応する時刻の操作がない。`day`・`noon`・`night`・`midnight` だけ |

### title

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `title <targets> (actionbar\|subtitle\|title) <title>` | ○ | 値によりランタイムまたは BE コマンド |
| `title <targets> (clear\|reset)` | ○ | BE コマンド |
| `title <targets> times <fadeIn> <stay> <fadeOut>` | ○ | BE コマンド |

### trigger

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `trigger <objective> …` | ○ | ランタイム |

### weather

| 形 | 判定 | 実行先・制限 |
| --- | --- | --- |
| `weather (clear\|rain\|thunder)` | ○ | BE コマンド。weather の継続時間の既定値は BE に従う |
| `weather (clear\|rain\|thunder) <duration>` | ○ | BE コマンド |

<!-- /generated -->
