# 旧形式の個数 `Count` をテキスト・`data merge`・`summon` に書いたとき（#1571）

Java 1.20.4 と BDS 1.26.71.1 で 2026-12-26 に測った。根拠はシナリオ [`convert/legacy-loaded-counts`](../../../scenarios/convert/legacy-loaded-counts.json)（38 項目が一致）。

## JSON テキストの `nbt`

`bossbar set <id> name` は、名前が今と同じ文字なら失敗する。これを使い、`nbt` の結果と文字を比べた。

| `nbt` | 対象 | 出る文字 |
| --- | --- | --- |
| `Item.Count`、`Item{Count:5b}.Count` | 5 個の落下アイテム | `5b` |
| `Item{Count:4b}.Count` | 同上 | 空 |
| `HandItems[{id:"minecraft:feather"}].Count` | 防具立て | `3b` |
| `Items[{Slot:2b}].Count` | チェスト | `7b` |
| `Inventory[0].Count` | 村人 | `3b` |

## `data merge entity` と `summon` の値

Java 1.20.4 は、リストを読み込むときに次のように扱う。

| 書いた値 | 結果 |
| --- | --- |
| `HandItems:[{id:…,Count:6b}]`（要素が 1 つ） | 主手に 6 個。命令は成功 |
| `{id:…}`（`Count` なし） | 空。`data merge` では、持っていた物がなくなる |
| `Count:260` | 4 個（byte に切り詰め） |
| 村人の `Inventory` の `Count` のない要素 | 省かれ、残りの要素が並ぶ |

`data modify entity … {} merge value {HandItems:…}`、`summon` の両手と防具 4 つ、`text_display` の `Passengers` に書いた防具立ての `HandItems` も、変換後の BE で同じ個数になった。

空の手に `HandItems:[{id:…},{}]`（`Count` なし）を `data merge` すると、Java 1.20.4 では成功する（同じシナリオの最初の記録で `#merge_uncounted` が 1）。BE では「変更なし」と区別できないため、残したシナリオでは、持っている物が空になる形だけを比べる。
