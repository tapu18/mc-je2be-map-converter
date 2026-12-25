# 旧形式の個数 `Count` のパスの読み書き（#1524）

Java 1.20.4 と BDS 1.26.71.1 で 2026-12-26 に測った。根拠はシナリオ [`convert/legacy-item-counts`](../../../scenarios/convert/legacy-item-counts.json)（59 項目が一致）と、プレイヤーの持ち物は [`item-nbt.servers.test.ts`](../../../packages/runtime-host/src/item-nbt.servers.test.ts)。

## Java 1.20.4 の `Item.Count` への書き込み

個数 5 などの落下アイテムに書いた。

| 書いた値 | 命令 | 書いた後の個数 |
| --- | --- | --- |
| 今と同じ個数の byte | 失敗（変更なし） | 変わらない |
| 今と同じ個数の int（`9`） | 成功 | 9 |
| `3.9f` | 成功 | 3 |
| `260` | 成功 | 4（byte に切り詰め） |
| `0b`、`-1b`、`"x"`、`data remove` | 成功 | アイテムのエンティティが消える |

- `data modify storage … set from entity … Item.Count` で写した値は byte で、`{n:5b}` に一致し `{n:5}` に一致しない。
- 額縁は、`5b` を書くと成功し個数は 1 のまま。`data remove … Item.Count` で空になり、額縁は残る。
- 村人の `Inventory[0].Count` を消すと、そのアイテムだけがなくなる。

変換後の BE でも、上のすべてと、防具立ての `HandItems[{id:…}].Count`・`ArmorItems[{id:…}].Count`、村人の `Inventory[…].Count` の読み取りが同じ結果になった。

## プレイヤーの持ち物

1.20.4 のサーバーに入れる試験プレイヤーがないため、Java の記録との照合はしていない。1.20.4 の文法で読んだ `SelectedItem.Count`・`Inventory[…].Count`・`EnderItems[…].Count` を変換して BDS のプレイヤーで実行し、Script API で入れた個数（4・4・6）と、防具の 1 が返ることを確かめた。個数の合わないフィルタ（`SelectedItem{Count:3b}`）は不一致になる。
