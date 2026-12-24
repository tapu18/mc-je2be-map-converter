## `data entity` の根のフィルタのアイテム（#1424）

Java 26.3（Carpet の試験プレイヤー）と BDS 1.26.71.1（GameTest の試験プレイヤー）で、`execute if|unless data entity <対象> {SelectedItem:{…}}`・`{Item:{…}}` を [`datapack/entity-root-item-filter`](../../../scenarios/datapack/entity-root-item-filter.json) で照合し、全件が一致した。

対象は、プレイヤー（黒の染料 3 個、白の染料 1 個、持ち物なし）、落下アイテム、召喚した額縁と光る額縁（中身あり、種類違い、空、`data remove … Item` の後）、marker。

| 確かめたこと | 両版の結果 |
| --- | --- |
| `id` | 同じ種類なら一致。名前空間のない `id:"black_dye"` は不一致 |
| `count` | `count:3` は一致、`count:3b` は不一致 |
| `custom_data` | 指定したキーだけの部分一致 |
| `{SelectedItem:{}}`・`{Item:{}}` | アイテムがあれば一致。手が空のプレイヤーと空の額縁は不一致 |
| そのキーを持たない種類（プレイヤーの `Item`、額縁の `SelectedItem`、marker） | 不一致。`unless` は成功する |
| ほかのキーとの組（`Tags`、`Inventory`） | 全部のキーが一致したときだけ一致 |
| フィルタの後のパス（`{…}.Item.id`、`{…}.Pos[0]`） | フィルタが一致したときだけ、続きのパスを読む |
| `data modify entity … {Item:{…}} merge value {…}` | フィルタが一致したときだけ書き込む |

### 照合していないこと

- 1.20.4 以前の `Count`、1.21.3 以前の数値の `custom_model_data`、1.21.4 以前の `Inventory` の直しは、単体テスト（`normalize-selector-items.test.ts`）だけで確かめた。
- プレイヤーが置いた額縁と、変換前から置かれていた額縁。
