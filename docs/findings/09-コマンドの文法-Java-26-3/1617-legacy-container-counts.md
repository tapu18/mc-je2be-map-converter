# 旧形式の個数 `Count` を容器で読み書きしたとき（#1617）

Java 1.20.4 と BDS 1.26.71.1 で 2026-12-26 に測った。根拠はシナリオ [`convert/legacy-container-counts`](../../../scenarios/convert/legacy-container-counts.json)（36 項目が一致）。

## 読み取り

チェストの `Items[0].Count`、`Items[{Slot:4b,Count:7b}].Count`、`Items[].Count` を `data modify storage … set|append from block` で写すと、Java では byte になる。`{a:5b}` に一致し、`{a:5}` に一致しない。`set string block` の結果は `"5b"`。

直す前の BE では int になり、`{a:5}` に一致した。

## 書き込み

個数 5 などのスタックの `Items[0].Count` に書いた。Java の結果は次のとおり。

| 書いた値 | 命令 | 書いた後 |
| --- | --- | --- |
| 今と同じ個数の byte（値、storage、別の容器から） | 失敗（変更なし） | 変わらない |
| 今と同じ個数の int（`5`） | 成功 | 5 |
| `3.9f` | 成功 | 3 |
| `260` | 成功 | 4（byte に切り詰め） |
| `0b`、`"x"`、`data remove` | 成功 | そのアイテムだけがなくなる |

直す前の BE では、同じ個数の byte を書くと成功し、同じ個数の int を書くと失敗した。落下アイテムの `Item.Count`（[#1524](1524-legacy-item-counts.md)）と同じ扱いに直した。
