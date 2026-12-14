# 互換性台帳の集計

Java 26.3 / BDS 1.26.70.3 / Geyser `03224e6f18805cfccff3bea37770320cb62193d2`。再生成手順と数値の範囲は [互換性台帳](compatibility-ledger.md)。

| 族 | 項目数 | 方式の内訳 | 台帳に対応づいた行・定義ファイル | 対応表・代表入力で出力ありと判定した項目の頻度比 | 書き換え器の出力行の割合 | 作品数 |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| advancement_trigger | 58 | runtime 10 / uninvestigated 48 | — 行・714 定義 | 98.60% | — | 8 |
| attribute | 40 | uninvestigated 40 | 22 行・— 定義 | 0.00% | 0.00% | 4 |
| click | 8 | uninvestigated 8 | 331 行・— 定義 | 0.00% | 0.00% | 4 |
| command | 1489 | native 61 / rewrite 170 / runtime 249 / approximation 109 / impossible 8 / uninvestigated 892 | 198027 行・— 定義 | 69.99% | — | 18 |
| component | 122 | uninvestigated 122 | 1702 行・— 定義 | 0.00% | 0.00% | 12 |
| effect | 40 | rewrite 36 / impossible 4 | 594 行・— 定義 | 96.63% | 87.88% | 16 |
| entity | 161 | rewrite 130 / asset 1 / uninvestigated 30 | 8987 行・— 定義 | 99.35% | 18.64% | 17 |
| game_rule | 59 | native 1 / rewrite 27 / impossible 31 | 181 行・— 定義 | 63.54% | 65.19% | 9 |
| hover | 3 | uninvestigated 3 | 238 行・— 定義 | 0.00% | 0.00% | 3 |
| loot_condition | 20 | runtime 7 / uninvestigated 13 | — 行・271 定義 | 92.99% | — | 6 |
| loot_entry | 9 | runtime 6 / uninvestigated 3 | — 行・618 定義 | 99.84% | — | 7 |
| loot_function | 42 | runtime 5 / uninvestigated 37 | — 行・1170 定義 | 88.46% | — | 5 |
| particle | 128 | approximation 92 / uninvestigated 36 | 1985 行・— 定義 | 77.93% | 3.83% | 14 |
| sound | 1991 | approximation 1970 / uninvestigated 21 | 1924 行・— 定義 | 97.61% | 91.63% | 15 |

| 方式 | 全項目数 |
| --- | ---: |
| native | 62 |
| rewrite | 363 |
| runtime | 277 |
| asset | 1 |
| approximation | 2171 |
| impossible | 43 |
| uninvestigated | 1253 |
| 合計 | 4170 |

入力があったアーカイブ 19 本、進捗・predicate・ルートテーブル定義 1325 ファイル。
全 115487 行のうち、版選択不能 5、範囲内で結果が異なる 93、マクロ 3630、構文不受理 2373、パース済みで形が対応づかない 1584。
形が対応づいた 107802 行で書き換え器が出力したのは 22330 行（20.71%、全入力の 19.34%）。うち警告付き 3663 行。

## 未調査の頻度上位20件（行数）

| 族 | 項目 | 行数 | 作品数 |
| --- | --- | ---: | ---: |
| command | `data modify entity target<minecraft:entity> targetPath<minecraft:nbt_path> merge value value<minecraft:nbt_tag>` | 55584 | 2 |
| command | `particle name<minecraft:particle> pos<minecraft:vec3> delta<minecraft:vec3> speed<brigadier:float> count<brigadier:integer> force viewers<minecraft:entity>` | 937 | 6 |
| command | `particle name<minecraft:particle> pos<minecraft:vec3> delta<minecraft:vec3> speed<brigadier:float> count<brigadier:integer> force` | 501 | 5 |
| component | `minecraft:custom_model_data` | 341 | 2 |
| click | `run_command` | 328 | 3 |
| particle | `minecraft:dust` | 290 | 6 |
| component | `minecraft:custom_name` | 276 | 9 |
| component | `minecraft:lore` | 260 | 4 |
| command | `function name<minecraft:function> with storage source<minecraft:resource_location>` | 253 | 5 |
| command | `advancement revoke targets<minecraft:entity> only advancement<minecraft:resource_key>` | 245 | 5 |
| hover | `show_text` | 238 | 3 |
| component | `minecraft:custom_data` | 197 | 5 |
| command | `loot replace entity entities<minecraft:entity> slot<minecraft:item_slot> loot loot_table<minecraft:loot_table>` | 137 | 3 |
| command | `attribute target<minecraft:entity> attribute<minecraft:resource> base set value<brigadier:double>` | 115 | 6 |
| component | `minecraft:tooltip_display` | 111 | 1 |
| component | `minecraft:enchantment_glint_override` | 92 | 3 |
| component | `minecraft:attribute_modifiers` | 88 | 1 |
| component | `minecraft:written_book_content` | 60 | 4 |
| command | `execute summon entity<minecraft:resource>` | 56 | 3 |
| command | `setblock pos<minecraft:block_pos> block<minecraft:block_state> strict` | 54 | 2 |

## 未調査の頻度上位20件（定義ファイル数）

| 族 | 項目 | 定義ファイル数 | 作品数 |
| --- | --- | ---: | ---: |
| loot_function | `minecraft:set_custom_model_data` | 31 | 2 |
| loot_function | `minecraft:set_damage` | 23 | 2 |
| loot_function | `minecraft:enchant_randomly` | 18 | 1 |
| loot_function | `minecraft:enchant_with_levels` | 11 | 1 |
| loot_condition | `minecraft:match_tool` | 8 | 4 |
| loot_condition | `minecraft:killed_by_player` | 8 | 1 |
| loot_function | `minecraft:set_potion` | 8 | 1 |
| loot_function | `minecraft:apply_bonus` | 7 | 2 |
| loot_function | `minecraft:explosion_decay` | 7 | 2 |
| loot_function | `minecraft:set_enchantments` | 7 | 2 |
| loot_function | `minecraft:set_written_book_pages` | 7 | 1 |
| loot_function | `minecraft:set_attributes` | 4 | 2 |
| loot_function | `minecraft:set_stew_effect` | 4 | 1 |
| advancement_trigger | `minecraft:used_totem` | 3 | 1 |
| loot_condition | `minecraft:survives_explosion` | 3 | 1 |
| loot_function | `minecraft:exploration_map` | 3 | 1 |
| advancement_trigger | `minecraft:item_durability_changed` | 2 | 2 |
| loot_function | `minecraft:fill_player_head` | 2 | 2 |
| advancement_trigger | `minecraft:villager_trade` | 2 | 1 |
| advancement_trigger | `minecraft:any_block_use` | 1 | 1 |
