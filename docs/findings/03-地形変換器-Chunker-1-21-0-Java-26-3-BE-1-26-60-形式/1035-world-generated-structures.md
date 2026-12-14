# ワールドに保存された構造物と部屋切替（#1035）

## 原本の保存データ

`この家には玄関がない (1).zip` 内の `NoEntrance/`（Java 1.21.11、DataVersion 4671）を読み取り専用で調査した。ZIP の SHA-256 は `8305a5227f4672055704266e209c33627a45537778129c059e9363509028ebdd`。ZIP にある `generated/minecraft/structures/*.nbt` の gzip NBT を読み、各 `blocks[].state` を `palette` で引いてブロック ID と件数を集計した。ブロックエンティティは `blocks[].nbt.id`、エンティティは `entities[].nbt.id` で集計した。座標と LOAD 設定は、全ディメンションの地形リージョンのチャンク NBT の `block_entities` から取得した。表の ID は共通の `minecraft:` を省略した。

### テンプレート 14 個

全ファイルの DataVersion は 4671。記録された 20,382 セルには 187 種のブロック ID がある。うち明示された `air` は 7,862 セル。ブロックエンティティは 12 ファイルに 237 件、エンティティは 10 ファイルに 158 件ある。

| ファイル | サイズ X × Y × Z | 記録セル / 全体 | ブロック ID 種数 | ブロックエンティティ | エンティティ |
| --- | --- | ---: | ---: | --- | --- |
| `bath` | 15 × 8 × 15 | 1,800 / 1,800 | 21 | `banner` 4、`campfire` 3、`decorated_pot` 1 | `block_display` 15、`item_frame` 4、`marker` 12 |
| `bed` | 15 × 8 × 15 | 1,800 / 1,800 | 32 | `barrel` 2、`bed` 14、`sign` 10 | `block_display` 22、`item_frame` 3 |
| `ceil_down` | 27 × 14 × 11 | 290 / 4,158 | 9 | `chest` 1 | 0 |
| `ceil_up` | 27 × 14 × 11 | 290 / 4,158 | 8 | `chest` 1 | 0 |
| `dark` | 15 × 8 × 15 | 1,800 / 1,800 | 13 | `bed` 14、`sign` 3 | 0 |
| `dark2` | 15 × 8 × 15 | 1,800 / 1,800 | 16 | `bed` 14、`chest` 1、`end_gateway` 2、`sign` 3 | `marker` 1 |
| `empty` | 15 × 8 × 15 | 1,800 / 1,800 | 2 | 0 | 0 |
| `entrance` | 15 × 8 × 15 | 1,800 / 1,800 | 42 | `banner` 4、`chest` 3、`decorated_pot` 2、`shelf` 4 | `block_display` 10、`marker` 5 |
| `gallery` | 15 × 8 × 15 | 1,800 / 1,800 | 38 | `banner` 1、`chest` 1、`copper_golem_statue` 1、`decorated_pot` 2、`sign` 5 | `marker` 10、`painting` 7 |
| `garage` | 15 × 8 × 15 | 1,800 / 1,800 | 40 | `beehive` 36、`blast_furnace` 1、`chest` 4、`comparator` 1、`copper_golem_statue` 2、`sign` 6 | `interaction` 7、`item_frame` 1、`marker` 6、`text_display` 2 |
| `kitchen` | 15 × 8 × 15 | 1,800 / 1,800 | 52 | `banner` 4、`barrel` 6、`beehive` 1、`blast_furnace` 2、`campfire` 8、`chest` 2、`decorated_pot` 1、`furnace` 2、`hopper` 6、`sign` 23、`smoker` 1 | `block_display` 3、`item_frame` 11、`marker` 3 |
| `library` | 15 × 8 × 15 | 1,800 / 1,800 | 26 | `beehive` 11、`chest` 3、`chiseled_bookshelf` 7、`copper_golem_statue` 2、`lectern` 1、`sign` 2 | `block_display` 7、`glow_item_frame` 6、`item_frame` 1、`marker` 13 |
| `safe` | 15 × 8 × 15 | 1,800 / 1,800 | 18 | `chest` 3、`copper_golem_statue` 2、`decorated_pot` 1、`dropper` 1、`sign` 2 | `marker` 8 |
| `sample` | 1 × 2 × 1 | 2 / 2 | 1 | 0 | `armor_stand` 1 |

`ceil_up` と `ceil_down` は各 4,158 セルのうち 290 セルを記録し、3,868 セルを省略している。両方に明示された空気もある。ほかの 12 ファイルは全セルを記録している。

<details>
<summary>テンプレートごとのブロック ID</summary>

- `bath` の 21 種は `air`、`bamboo_planks`、`black_stained_glass_pane`、`blackstone`、`campfire`、`decorated_pot`、`glass`、`iron_trapdoor`、`lever`、`pale_moss_carpet`、`quartz_bricks`、`quartz_pillar`、`redstone_wire`、`smooth_quartz`、`smooth_quartz_slab`、`smooth_quartz_stairs`、`tripwire_hook`、`water`、`waxed_exposed_copper_trapdoor`、`white_carpet`、`white_wall_banner`。
- `bed` の 32 種は `air`、`barrel`、`blue_bed`、`blue_concrete`、`blue_ice`、`dark_oak_planks`、`dark_oak_slab`、`dark_oak_trapdoor`、`dark_oak_wall_sign`、`glass`、`light_blue_bed`、`light_blue_concrete`、`lime_bed`、`lime_concrete`、`oak_slab`、`oak_stairs`、`oak_trapdoor`、`oak_wall_sign`、`orange_bed`、`orange_concrete`、`purple_bed`、`purple_concrete`、`red_bed`、`red_concrete`、`sculk`、`sea_lantern`、`spruce_fence`、`spruce_log`、`spruce_trapdoor`、`white_carpet`、`yellow_bed`、`yellow_concrete`。
- `ceil_down` の 9 種は `air`、`amethyst_cluster`、`chest`、`end_rod`、`iron_chain`、`magenta_stained_glass_pane`、`mangrove_trapdoor`、`purple_stained_glass`、`spruce_log`。
- `ceil_up` の 8 種は `air`、`amethyst_cluster`、`chest`、`end_rod`、`magenta_stained_glass_pane`、`mangrove_trapdoor`、`purple_stained_glass`、`spruce_log`。
- `dark` の 13 種は `air`、`black_concrete`、`blue_bed`、`light`、`light_blue_bed`、`lime_bed`、`oak_slab`、`oak_stairs`、`oak_wall_sign`、`orange_bed`、`purple_bed`、`red_bed`、`yellow_bed`。
- `dark2` の 16 種は `air`、`barrier`、`black_concrete`、`blue_bed`、`chest`、`end_gateway`、`light`、`light_blue_bed`、`lime_bed`、`oak_slab`、`oak_stairs`、`oak_wall_sign`、`orange_bed`、`purple_bed`、`red_bed`、`yellow_bed`。
- `empty` の 2 種は `dark_oak_planks`、`oak_planks`。
- `entrance` の 42 種は `air`、`allium`、`barrier`、`birch_fence`、`birch_shelf`、`birch_slab`、`birch_stairs`、`black_wall_banner`、`blue_carpet`、`blue_orchid`、`cave_vines`、`cave_vines_plant`、`chest`、`cornflower`、`crimson_nylium`、`dandelion`、`dark_oak_door`、`dark_oak_planks`、`decorated_pot`、`diorite`、`grass_block`、`ladder`、`lantern`、`light_blue_carpet`、`light_gray_stained_glass`、`lime_carpet`、`mud`、`oak_log`、`oak_planks`、`oak_slab`、`orange_carpet`、`orange_tulip`、`poppy`、`red_carpet`、`red_wall_banner`、`scaffolding`、`spruce_planks`、`spruce_stairs`、`tuff`、`warped_roots`、`wildflowers`、`yellow_carpet`。
- `gallery` の 38 種は `air`、`bamboo_mosaic_slab`、`bamboo_slab`、`blackstone_slab`、`blue_carpet`、`blue_glazed_terracotta`、`blue_stained_glass`、`cyan_terracotta`、`dark_oak_fence`、`dark_oak_planks`、`dark_oak_slab`、`dark_oak_trapdoor`、`dark_oak_wall_sign`、`decorated_pot`、`gray_wall_banner`、`honeycomb_block`、`light`、`light_blue_carpet`、`light_blue_stained_glass`、`lime_carpet`、`lime_stained_glass`、`lodestone`、`orange_carpet`、`orange_stained_glass`、`pale_oak_slab`、`purple_carpet`、`purple_stained_glass`、`red_carpet`、`red_stained_glass`、`scaffolding`、`soul_lantern`、`spruce_log`、`spruce_trapdoor`、`waxed_copper_bulb`、`waxed_copper_chest`、`waxed_copper_golem_statue`、`yellow_carpet`、`yellow_stained_glass`。
- `garage` の 40 種は `acacia_planks`、`acacia_slab`、`acacia_stairs`、`acacia_wall_sign`、`air`、`andesite`、`beehive`、`blast_furnace`、`blue_stained_glass`、`cartography_table`、`chest`、`comparator`、`crafting_table`、`dark_oak_planks`、`dead_tube_coral_fan`、`deepslate_brick_stairs`、`fletching_table`、`iron_chain`、`ladder`、`lantern`、`light_blue_stained_glass`、`lime_stained_glass`、`loom`、`oak_planks`、`oak_slab`、`orange_stained_glass`、`purple_stained_glass`、`rail`、`red_stained_glass`、`scaffolding`、`smithing_table`、`smooth_stone`、`soul_lantern`、`spruce_log`、`spruce_planks`、`stone_brick_stairs`、`tinted_glass`、`waxed_exposed_copper_golem_statue`、`waxed_oxidized_copper_golem_statue`、`yellow_stained_glass`。
- `kitchen` の 52 種は `air`、`andesite_wall`、`barrel`、`barrier`、`beehive`、`blast_furnace`、`brown_carpet`、`campfire`、`chest`、`crafting_table`、`dark_oak_leaves`、`dark_oak_planks`、`dark_oak_wall_sign`、`dead_bush`、`decorated_pot`、`deepslate`、`furnace`、`glass`、`grass_block`、`gray_carpet`、`gray_concrete`、`gray_wall_banner`、`heavy_weighted_pressure_plate`、`hopper`、`iron_bars`、`iron_chain`、`iron_trapdoor`、`lantern`、`lava`、`mangrove_trapdoor`、`mud_brick_slab`、`mushroom_stem`、`oak_leaves`、`oak_planks`、`oak_wall_sign`、`pale_oak_planks`、`pale_oak_slab`、`pale_oak_trapdoor`、`pale_oak_wall_sign`、`polished_blackstone_button`、`smoker`、`soul_sand`、`spruce_fence`、`spruce_log`、`spruce_planks`、`spruce_slab`、`spruce_stairs`、`spruce_wall_sign`、`stone_button`、`tripwire_hook`、`water_cauldron`、`waxed_exposed_cut_copper`。
- `library` の 26 種は `air`、`barrier`、`beehive`、`bookshelf`、`chest`、`chiseled_bookshelf`、`crimson_fence`、`crimson_trapdoor`、`dark_oak_planks`、`dark_oak_stairs`、`emerald_block`、`gold_block`、`lectern`、`loom`、`mangrove_slab`、`oak_planks`、`oak_slab`、`oak_wall_sign`、`piston_head`、`redstone_wall_torch`、`smooth_stone`、`spruce_log`、`sticky_piston`、`waxed_oxidized_copper_golem_statue`、`waxed_oxidized_copper_lantern`、`waxed_weathered_copper_golem_statue`。
- `safe` の 18 種は `air`、`barrier`、`chest`、`decorated_pot`、`dropper`、`pale_oak_trapdoor`、`pale_oak_wall_sign`、`polished_andesite`、`polished_andesite_slab`、`polished_diorite`、`polished_diorite_slab`、`red_carpet`、`sea_lantern`、`stripped_pale_oak_wood`、`waxed_exposed_copper_bars`、`waxed_exposed_copper_golem_statue`、`waxed_weathered_copper_golem_statue`、`waxed_weathered_copper_grate`。
- `sample` の 1 種は `air`。

</details>

### LOAD 11 個

地形リージョンにあるストラクチャーブロックの内訳は LOAD 11 個と SAVE 14 個。LOAD 11 個すべてで `mirror=NONE`、`integrity=1.0`、`seed=0`、`powered=0`。回転は `NONE` が 7 個、`CLOCKWISE_180` が 3 個、`COUNTERCLOCKWISE_90` が 1 個。`ignoreEntities=0` は 8 個、`1` は 3 個。

| 座標 X / Y / Z | 保存時の name | posX / posY / posZ | sizeX / sizeY / sizeZ | rotation | ignoreEntities |
| --- | --- | --- | --- | --- | ---: |
| 26 / -60 / 192 | `minecraft:bed` | 18 / 5 / -37 | 15 / 8 / 15 | `COUNTERCLOCKWISE_90` | 0 |
| 24 / -60 / 194 | `minecraft:empty` | 22 / 5 / -24 | 15 / 8 / 15 | `CLOCKWISE_180` | 0 |
| 28 / -60 / 194 | `minecraft:empty` | 28 / 5 / -38 | 15 / 8 / 15 | `NONE` | 0 |
| 24 / -59 / 196 | `minecraft:empty` | 22 / 12 / -19 | 15 / 8 / 15 | `CLOCKWISE_180` | 0 |
| 28 / -59 / 196 | `minecraft:empty` | 28 / 12 / -33 | 15 / 8 / 15 | `NONE` | 0 |
| 24 / -60 / 198 | `minecraft:empty` | 22 / 5 / -13 | 15 / 8 / 15 | `CLOCKWISE_180` | 0 |
| 28 / -60 / 198 | `minecraft:empty` | 28 / 5 / -27 | 15 / 8 / 15 | `NONE` | 0 |
| 26 / -60 / 200 | `minecraft:ceil_down` | 12 / 7 / -14 | 27 / 14 / 11 | `NONE` | 1 |
| 26 / -57 / 200 | `minecraft:ceil_up` | 12 / 4 / -14 | 27 / 14 / 11 | `NONE` | 1 |
| 32 / -56 / 209 | `minecraft:dark` | 0 / 1 / 0 | 15 / 8 / 15 | `NONE` | 0 |
| 56 / -56 / 209 | `minecraft:dark2` | 0 / 1 / 0 | 15 / 8 / 15 | `NONE` | 1 |

## 実サーバーの比較

Java 26.3、Chunker 1.21.0（出力 `BEDROCK_R26_60`）、BDS 1.26.70.3 で、[合成ワールドを使う実機テスト](../../../poc/world-generated-structures/load.servers.test.ts)を実行した。テンプレートは DataVersion 4671 の gzip NBT で、金またはエメラルドのブロック、明示 air、未記録セルがこの順に並ぶ。ロード前にダイヤブロックで埋めて、どのセルが変わったかを確認した。

| 操作 | 実測結果 |
| --- | --- |
| Java 26.3 のワールド直下のテンプレート解決 | `generated/probe/structure/` の NBT は LOAD ブロックから読み込めた。同じ内容を旧 `generated/probe/structures/` に置いた別 ID は、`place template` で「該当 ID なし」になった。 |
| Java の名前と起動 | `data modify block … name set value` および `set string storage` の更新後、`data get block … name` で新しい ID が読めた。`if data block` と `unless data block` は更新後の名前を判定した。名前の更新だけでは配置されず、直上への赤石設置で新しい内容を配置した。同じ関数で赤石を置いてすぐ空気に戻すパルスでもロードできた。 |
| BDS の名前の読み書き | `data get block`、`data modify block`、`execute if data block` はいずれも `data` が構文エラーになった。BDS が保存したブロックエンティティでは名前は `structureName` に入った。 |
| BDS のコマンドで配置（案 A） | 合成 NBT を `buildMcstructure` で生成してビヘイビアーパックに入れると、`structure load` で ID を選んで配置できた。Java と BDS の両方で明示 air は既存ブロックを消し、未記録セルはダイヤブロックを保持した。BE では `fillAir: false` で未記録セルを `-1` にした。 |
| Chunker の LOAD と赤石（案 B） | LOAD モードと `structureName`、相対オフセット、`ignoreEntities` は BDS で採取した保存データにも残った。赤石を加えても参照先なしではロードしなかった。同じ ID を BDS の `structure save … memory` で補うと、再度の赤石入力で配置できた。 |
| BDS の合成 LOAD と赤石（案 B） | `structureName` を設定した LOAD ブロックを .mcstructure で配置すると、パック内テンプレートを直上の赤石でロードした。別 ID に設定済みの LOAD ブロックに置き換えると、次の赤石入力で別テンプレートをロードした。これで確認したのはブロックエンティティごとの置換と起動で、同じブロックの名前だけを更新する操作は上の構文検証で受理されなかった。 |

無回転では両版とも `(10, -48, 10)` がテンプレートの起点になった。Java の LOAD では回転時もテンプレートのローカル原点が起点 `(10, -46, 10)` に来た。BDS の `structure load` はこの合成例で、180° のとき `(8, -46, 10)`、反時計回り 90°（`270_degrees`）のとき `(10, -46, 8)` を指定すると Java と一致した。これらは幅 3・奥行き 1 のテストで、X または Z 方向に 2 セルずらした結果。BDS のネイティブ LOAD は無回転で比較した。

### 原本のブロック層の試行

14 ファイルに記録された全 20,382 セルの Java ブロック ID と完全なプロパティ集合を、固定 Geyser 対応表（`03224e6f18805cfccff3bea37770320cb62193d2`）の行と照合できた。この行の BE ID・状態を第一層に書き、未記録セルを `-1` にして、ローカルの一時パックに .mcstructure を生成した。BDS の読み込み済み領域で 14 個を順に `structure load` した結果、すべて成功件数が 1 だった。

この試行では保存ブロックエンティティ 237 件とエンティティ 158 件の内容を出力していない。水没状態は `smooth_quartz_stairs` の 30 セルにあり、第二層への水の出力は試行範囲外。成功件数はロードの受理を示し、全セルの状態照合とマップのプレイ確認は後続で行う。

## 後続

- #1047 が、ワールド直下の旧・新ディレクトリの取り込みと .mcstructure 化を担当する。#950 と共用する範囲はテンプレート NBT・ブロック状態・パック内 ID と配置 API。参照元の収集は、ワールド直下の構造物とデータパック内の構造物で異なる。
- #1048 が、LOAD ブロックの名前と条件の再現、赤石起動に応じた配置を担当する。アイテムの `SelectedItem` 由来の名前、全設定での回転・エンティティの挙動、セーブ後の復元は後続の照合対象。
- #902 と #976 は、汎用の構造物変換とランタイムの対応で残るマップ固有の関数・チェーン（案 C）の受け皿。構造物側の未変換項目は #1047 のレポートに残し、部屋の仕掛けが動くかは #901 のプレイ確認につなぐ。

再現コマンド（合成データを使用）

```sh
npm run test:servers -- poc/world-generated-structures
```
