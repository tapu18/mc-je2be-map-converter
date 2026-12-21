# BE の `clear` に書けないアイテム ID（#974）

BDS 1.26.70.3 で、対応表の全アイテム（BE の ID で 1,606 種）を測った。根拠は [`poc/clear-items`](../../../poc/clear-items)（`results.json`）。ID ごとに `ItemStack` を1つ試験プレイヤーに持たせ、変換器が書く形の `clear <対象> <ID> <データ値> -1` を実行した。

| 結果 | BE の ID |
| --- | --- |
| 構文エラーになる | `minecraft:written_book`、`minecraft:unknown` |
| 構文は通るが消えない | なし |

- `minecraft:unknown` は、BE にない `test_block`・`test_instance_block` の対応先。複数の Java の ID が共有するため、変換器は以前から「区別できる対応がない」と診断する。
- 複数の Java のアイテムが同じ ID を共有するもの（データ値で分かれる ID など）は、その ID の代表1つだけを測った。`air` は空のスロットと区別できないため、構文だけを確かめたことになる。

`written_book` の `clear` は、コンポーネント条件付きと同じランタイムの経路で処理する。上限 0 の照会・上限付き・全消去の結果値が Java と一致し、`writable_book` と `book` は残ることを、シナリオ [`datapack/clear-written-book`](../../../scenarios/datapack/clear-written-book.json) で照合した。
