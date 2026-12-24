## アンロード時の `beforeEvents.entityRemove` で書いた値は保存されないことがある（#1112）

BDS 1.26.70.3。[entity-age の PoC](../../../poc/entity-age/entity-age.servers.test.ts) の `unload()` を、GitHub Actions の `ubuntu-latest` で計42回流した（PR #1266 の一時 workflow）。[run 51013665170](https://github.com/tapu18/silkport/actions/runs/51013665170) で9台×3回、アイテムを出した直後にも値（`early`）を書く版で [run 51024451314](https://github.com/tapu18/silkport/actions/runs/51024451314) の5台×3回。

| 手順 | 42回すべて |
| --- | --- |
| アイテムを出し、100 tick 後に `tickingarea remove` | アイテムは 102 tick 目に無効になり、チャンクもアンロードされた |
| `beforeEvents.entityRemove` の中で `setDynamicProperty` し、すぐ読み返す | 書いた値が読めた |
| 400 tick 後に `tickingarea add` で読み込み直す | 504 tick 目に同じ ID のアイテムが戻った |

戻ったアイテムでは、`beforeEvents.entityRemove` で書いた値は41回で残っていた。1回（job 157495972271 の2回目）は動的プロパティが1つもなかった（`getDynamicPropertyIds()` が `[]`）。同じ回の再起動では、`stop` で発生した `beforeEvents.entityRemove` で書いた値が4個体とも保存されていた。

- [#970 の記録](970-entity-age.md)の「その中で書いた動的プロパティは保存された」は、アンロードについては常には成り立たない。

`early` を書いた15回は、すべて `early` も `beforeEvents.entityRemove` で書いた値も残っていた。値が失われた個体に何が残るかは [#1267](1267-unload-save-loss.md) で測った。
