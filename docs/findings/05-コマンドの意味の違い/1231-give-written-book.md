# BE の `give` に書けないアイテム ID と、中身のない署名済みの本（#1231）

BDS 1.26.70.3 で、対応表の全アイテム（BE の ID で 1,606 種）を測った。根拠は [`poc/give-items`](../../../poc/give-items)（`results.json`）。変換器が使う ID とデータ値で `give <対象> <ID> 1 <データ値>` を実行し、試験プレイヤーの持ち物を読んだ。複数の Java のアイテムが共有する ID は、代表1つだけを測った。

| 結果 | BE の ID |
| --- | --- |
| 構文エラーになる | `minecraft:written_book`、`minecraft:unknown` |
| 構文は通るが、持ち物に同じ ID のアイテムがない | `minecraft:air`（空のまま） |

最初の測定では `minecraft:light_block` も `minecraft:light_block_0` になった。対応表を `minecraft:light_block_15` に補正した後は、同じ ID で渡る（[#1357](1357-light-item.md)）。

書けない ID は [`clear`](974-clear-written-book.md) と同じ2つ。`minecraft:unknown` は BE にない `test_block`・`test_instance_block` の対応先で、変換器は以前から「区別できる対応がない」と診断する。

## 中身のない署名済みの本

`new ItemStack("minecraft:written_book")` で作れる。`isSigned` は `true`、題と著者は空文字、ページは 0、最大 16 個。1 個と 2 個を続けて `addItem` すると 3 個に重なった。未署名の本に `signBook("", "")` した場合も、読める値は同じだった。クライアントでの表示は測っていない。

ID だけの `give <対象> written_book` は、コンポーネント付きと同じランタイムの経路で処理する。結果値、個数、16 個を超えたときの分かれ方、中身のある本と重ならないこと、対象がいないときの失敗を、シナリオ [`datapack/give-written-book`](../../../scenarios/datapack/give-written-book.json) で Java と照合した。
