## プレイヤーの持ち物・装備の NBT セレクタ（#893）

Java 26.3（Carpet の試験プレイヤー）と BDS 1.26.66.1（GameTest の試験プレイヤー）で、`@a[nbt={…}]` と `@a[nbt=!{…}]` を [`datapack/player-item-selectors`](../../../scenarios/datapack/player-item-selectors.json) で照合し、全件が一致した。

| 確かめたこと | 両版の結果 |
| --- | --- |
| `Inventory:[{…}]` | 1つのスタックが要素の条件をすべて満たすと一致。`bread` が3個、`paper` が1個のとき `{id:"minecraft:paper",count:3}` は不一致 |
| 要素が複数 | 要素ごとに満たすスタックがあれば一致。2つの要素が同じスタックに当たってもよい |
| 型と ID | `count:1b`・`Slot:9`（int）・`id:"bread"`（名前空間なし）は不一致 |
| `custom_data` | 指定したキーだけの部分一致。リストは要素の包含、空のリスト `[]` は空のときだけ一致、`0b` と `0` は別 |
| `damage`・`custom_model_data` | 値が同じなら一致 |
| `Inventory` の範囲 | 手持ち（`Slot:0b`）を含み、防具とオフハンドを含まない |
| `Inventory:[]` | 持ち物が空のときだけ一致 |
| `equipment` | `head`・`feet`・`offhand` を読める。空のスロットは `{}` にも不一致。`mainhand` は手に持っていても不一致 |
| `equipment:{}` | どれかのスロットに装備があれば一致し、何もなければ不一致 |
| `SelectedItem:{}` | 手に何もなければ不一致 |
| BE で Java の ID が一意に決まらないスタック（`white_bed`） | 一緒に持っていても、ほかのアイテムの条件の結果は変わらない |

`@s`・`@p`・`@e[type=player]`・predicate の `nbt`・`tag @a[nbt=…] add` でも一致した。`damage` と `custom_model_data` を持つスタックは BE の `item replace … with` では作れない（#180）ため、チェストの `Items` から `item replace … from block` で持たせた。

### 照合していないこと

- Java 1.21.4 以前の `Inventory` は防具（`Slot` 100〜103）とオフハンド（-106）を含む形として読む。1.20.4 以前の `Count`・`tag` は `count`・`custom_data` として比べる。この2つは単体テスト（`normalize-selector-items.test.ts`）だけで、旧版の Java の試験プレイヤーとは比べていない。`tag` に `CustomModelData` や `Damage` などの専用の項目があれば、未対応として報告する。
- スタックできるアイテムの `custom_data` は BE で保持できない（#966）。
