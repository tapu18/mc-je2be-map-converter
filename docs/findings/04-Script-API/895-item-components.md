# `give`・`item replace` のコンポーネント（#895）

Java 26.3 と BDS 1.26.66.1（`@minecraft/server` 2.11.0）で比べた。根拠の欄の意味は次のとおり。

- **シナリオ**：[datapack/item-components](../../../scenarios/datapack/item-components.json)。Java の記録と BDS の結果が3回とも完全に一致した。
- **操作**：[item-command.servers.test.ts](../../../packages/runtime-host/src/item-command.servers.test.ts) のアドベンチャーモードの試験。Carpet の偽プレイヤーと SimulatedPlayer で同じ関数を実行し、壊す・置く操作の結果を比べた。3回とも一致した。
- **手元**：2026-12-13 に BDS だけで一度測り、試験には入れていない。

## 写した結果

| 内容 | 結果 | 根拠 |
| --- | --- | --- |
| `can_break` | 列挙したブロックだけ壊せる。Java と同じ | 操作 |
| `can_place_on` | 列挙したブロックの上にだけ置ける。積み重なるアイテムでも同じ | 操作 |
| `unbreakable` | 壊しても損傷が増えない。付けない同じツルハシは 1 増える | 操作 |
| `damage` | `nbt=` の条件と、壊した後の値が Java と一致する | シナリオ、操作 |
| `custom_model_data` | `=` は4つのリストすべての完全一致。空のリストは省略と同じ。整数で書いた `floats` も一致する | シナリオ |
| `enchantment_glint_override` | `=` は値の一致。`written_book` は指定しなくても `true` に一致する。持たないアイテムは有無の条件に一致しない | シナリオ |
| `food`・`consumable`・`attribute_modifiers` など | 省いてもアイテムと個数は Java と同じになる | シナリオ |

## Script API の性質

| 項目 | 結果 | 根拠 |
| --- | --- | --- |
| `ItemStack.nameTag` の上限 | UTF-8 で 255 **バイト**。「あ」255 文字は例外、85 文字は入る | 手元 |
| `nameTag` に空文字 | 名前なしになる | 手元 |
| `setLore` の上限 | API の文書は 20 行・1 行 50 文字だが、1 行 1,000 文字と 100 行が例外にならず、チェストに入れて取り出しても残った。クライアントの表示は未確認 | 手元 |
| `setCanDestroy`・`setCanPlaceOn` | 積み重なるアイテムにも付く。`isStackable` は `true` のまま。付いたもの同士は重なり、付いていないものとは重ならない。チェストの出し入れで残る | 手元 |
| 同上の引数 | `minecraft:` を省いた ID も通る。重複は1つになる。存在しない ID は例外 | 手元 |
| 耐久値の `unbreakable` | 動的プロパティ・`setCanDestroy`・名前・説明と併用でき、複製とチェストの出し入れで残る | 手元 |

説明・名前・`setCanDestroy`・`setCanPlaceOn` の再起動後の保持と、説明の正確な上限は [#966 の実測](966-stackable-item-data.md)。耐久値の `unbreakable` の再起動後は測っていない。

## コーパスの頻度と対応

配布マップ20本の `give`・`item`・`clear` のうち、パースできた 1,123 行を変換器の判定にかけた（マクロ行と、文法を用意していない版の行は除く）。この変更で、実行できると判定される行は 520 から 865 に増えた。判定だけの数で、積み重なるアイテムの `custom_data` のように実行時に失敗する行も含む。

| コンポーネント | 行数 | 作品数 | 扱い |
| --- | ---: | ---: | --- |
| `custom_name` | 290 | 11 | 写す |
| `lore` | 269 | 6 | 写す |
| `custom_model_data` | 266 | 2 | 条件用の値だけ残す |
| `custom_data` | 120 | 6 | 写す（当時は積み重ならないアイテムだけ。#981 で[積み重なるアイテムにも保存](981-stackable-item-data-storage.md)） |
| `tooltip_display` | 113 | 2 | 省く（注意） |
| `attribute_modifiers` | 88 | 1 | 省く（要対応） |
| `enchantment_glint_override` | 85 | 5 | 条件用の値だけ残す |
| `written_book_content` | 65 | 6 | 写す |
| `max_damage` | 45 | 1 | 省く（要対応） |
| `consumable`・`food`・`use_cooldown` | 37・29・12 | 2・1・1 | 省く（要対応） |
| `entity_data`・`block_entity_data` | 23・7 | 2・2 | 失敗する |
| `unbreakable` | 22 | 3 | 写す |
| `item_name` | 20 | 3 | 写す |
| `enchantments` | 14 | 3 | 写す |
| `max_stack_size` | 8 | 1 | 省く（要対応） |
| `item_model` | 7 | 2 | 省く（注意） |
| `can_place_on`・`can_break` | 7・5 | 2・3 | 写す。`can_place_on` の6行は条件が空（`{}`）で、失敗する |
| `damage` | 3 | 2 | 写す |

残った失敗の多くは `item modify`（102 行）、未対応のスロットか対象（84 行）、独自フォントの本（28 行）、`entity_data`（17 行）。
