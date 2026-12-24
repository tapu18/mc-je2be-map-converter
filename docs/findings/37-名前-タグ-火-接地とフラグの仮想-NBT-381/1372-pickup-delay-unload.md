## 落下アイテムの `PickupDelay` のアンロード時の保存（#1372）

BDS 1.26.70.3。ランタイムは `PickupDelay` を毎 tick 数え、個体の動的プロパティには 20 tick ごとに書く。アンロードの前に書いていなかったため、戻ったアイテムは最後に書いた値から数え直していた。

[entity-age.servers.test.ts](../../../packages/runtime-host/src/entity-age.servers.test.ts) の `keeps the ages and pickup delays of entities whose chunk unloads…` で測った。落下アイテム300個に `data modify entity … PickupDelay set value 10000s` を実行し、約 100 tick 後に ticking area を消してアンロードする。`beforeEvents.entityRemove` で個体に残る値を、書いた値から経過した `system.currentTick` を引いた値と比べた。

| ランタイム | 1回目のアンロード | 戻したあと、2回目のアンロード |
| --- | --- | --- |
| 対策の前（1回） | 300個すべて 18 tick 大きい | （1回目の結果だけを見た） |
| 対策の後（3回） | 300個すべて 1 tick 大きい | 300個すべて 1 tick 大きい（戻った時点の値から数えた差） |

1 tick の差はどの回も同じで、テストは ±1 tick を許す。

対策は `Age` と同じで（[#1267](1267-unload-save-loss.md)）、`beforeEvents.entityRemove` で個体とワールドの動的プロパティに書き、戻ったときにワールド側を優先する。同じテストで、半数の個体を古い値に戻しても、300個すべてがアンロードした時点の値に戻った。アンロードしたまま再起動した場合も同じで、戻ったあとにワールド側の値は残らなかった。強制終了で失う分（最大 20 tick）は変わらない。
