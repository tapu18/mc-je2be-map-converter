# 旧アイテム `tag` への書き込みと、直した後のパスの照合（#1418）

Java 1.20.4 と 1.20.5 の実サーバーで 2026-12-25 に測った。根拠は [`versioned-grammar-item-writes.servers.test.ts`](../../../packages/bridge/src/versioned-grammar-item-writes.servers.test.ts)。

1.20.4 の命令をそのまま 1.20.4 で、`normalize1_20_5ItemsAndText` がパスを直した命令を 1.20.5 で実行し、命令ごとの結果（`execute store result`）と、実行後のアイテムの ID・独自のキー・名前・説明を比べた。下のすべてで一致した。

| 対象 | 確かめた書き込み |
| --- | --- |
| 落下アイテムの独自のキー | `set value`（新しいキー、同じ値、存在しないキーの下、リストの要素）、`append`・`prepend`・`insert`・`merge`、`remove`（あるキー、ないキー）、`execute store result` |
| 落下アイテムの独自のキーへの `set from entity` | マーカーの `Pos`・`Rotation`・`data` |
| 光る額縁 | `UUID` の `set from entity`、`display.Name` |
| 落下アイテムの `display.Name`・`display.Lore` | `set value`、看板の `front_text.messages` からの `set from`・`append from`、`Lore` の `set value []`・`append`・`prepend`・`insert`、行の `set`・`remove`、`Lore[]` の `set`、全体の `remove` |
| チェストの `Items[{Slot:0b}]`、防具立ての `HandItems[0]` | 独自のキーと `display.Name` の `set value` |

比べるときに同じとみなした違いが 2 つある。

- 1.20.5 は `{"text":"x"}` を `"x"` に書き直して保存する
- 1.20.5 は、`custom_data` の中の int だけのリスト `[2]` を int 配列 `[I;2]` に変える

## JSON テキストでない値

`display.Name` に `"{broken"` と `5` を、`display.Lore` に `"{broken"` を書いた。命令はどちらの版でも成功する（結果は 1）。

| 版 | 書いた後 |
| --- | --- |
| 1.20.4 | 書いた値がそのまま `tag.display` に残る |
| 1.20.5（`custom_name`・`lore` に書く） | その成分だけが消え、アイテムは残る |

結果が変わるため、変換器は直接書かれたこの形の値を直さず、`CMD_VERSION_UPGRADE` で報告する。
