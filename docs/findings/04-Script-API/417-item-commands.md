# アイテムの受け渡し・交換・照合（#417）

## 中規模11本の集計

配布 ZIP 19本を読み取り専用で `scripts/dump_commands.py` に渡し、コマンドが300〜2,500行の11本を抽出した（計11,663行）。`scripts/command_patterns.py` の `tokenize` で実行位置・条件・`return run` の内側までたどり、終端ごとに数えた。個数は引数を明示した行数。コンポーネントは引数中のキーを行単位で重複を除いて数えた。マクロを含む行はキーの出現数には含めるが、静的に値を読めるとは限らない。

| 終端 | 全行数 | 形 | コンポーネント等を含む行 | 個数を明示 |
| --- | ---: | --- | ---: | ---: |
| `give` | 74 | コンポーネントなし9、あり65 | 65 | 35 |
| `item` | 113 | `replace entity` 58、`replace block` 51、`modify block` 4。置換のうち `with` 82、`from` 27 | `with` のうち16 | 54 |
| `clear` | 51 | アイテム引数なし21、ID のみ21、条件付き9 | 9 | 8 |

| コンポーネントまたは条件 | `give` | `item … with` | `clear` |
| --- | ---: | ---: | ---: |
| `written_book_content` | 33 | 3 | 0 |
| `custom_name` | 8 | 13 | 0 |
| `lore` | 13 | 7 | 0 |
| `custom_data` | 1 | 4 | 8 |
| `enchantments` | 3 | 0 | 0 |
| `enchantment_glint_override` | 0 | 4 | 0 |
| `block_entity_data` | 7 | 0 | 0 |
| `lodestone_tracker` | 0 | 0 | 1 |

置換先で多かった単一スロットは `weapon.mainhand` 10行、`weapon.offhand`・`inventory.0`・`inventory.1` 各9行、`container.4` 6行。どのスロットも `with` と `from` を合わせた行数。

同じ行に複数のコンポーネントがある。ほかに `give` では `unbreakable` 4、`potion_contents`・`can_break`・`item_name` 各3、`recipes`・`item_model`・`can_place_on`・`damage` 各1が見つかった。文字列から拾った `if/unless items` は60行（うち `custom_data` が現れるものは9行）。`nbt=` と `custom_data` の両方が現れる5行は `Item` も含んだ。非公開 ZIP の内容とコマンド本文は含めていない。

## Java 26.3 と BDS 1.26.66.1

根拠は [item-command.servers.test.ts](../../../packages/runtime-host/src/item-command.servers.test.ts)。Java の Carpet プレイヤーと BDS の SimulatedPlayer で、同じ Java データパックの関数を実行した。BDS 側では同梱時に変換した IR と対応表を使った。

- BE ネイティブの `give` と `replaceitem` で個数を指定できた。`clear` の上限0では持ち物が変わらず、正の上限では指定数だけ消えた。
- 剣に名前・説明・レベル2のエンチャントを付け、名前と説明付きリンゴを3個渡した。著者・題名・本文を指定した本は、BE で未署名の本を作り `signBook` で署名した後、署名状態と本文を読み返した。
- `item replace … with` と `from` でプレイヤーの枠とチェストを更新した。コピー先のチェストでも剣の名前・説明・エンチャントおよび型付き `custom_data` の一致を確認した。取得元は残った。
- `custom_data` は既存のスタック用動的プロパティに NBT 型を保持して格納した。通常のリンゴへの動的プロパティ設定は API が拒否した。試験で使った剣では、完全一致と部分一致を区別でき、`SelectedItem` と落下アイテムの `Item` に対する `nbt=`、ホットバーとチェストに対する `execute if items`、`clear` の照会と上限付きの除去が Java と一致した。

今回の対応判定は単独で読めるブロック容器、API が公開するインベントリ・装備枠、一意で補助データ値のないアイテム ID、静的な名前・説明、および初代の署名済み本に限る。未対応のコンポーネント、アイテムタグ、修飾子、条件、スロット指定は変換レポートに理由が出る。実行時にしか分からない対象・容器の状態、スタック上限、動的プロパティとエンチャントの可否には Script API の制約がある。
