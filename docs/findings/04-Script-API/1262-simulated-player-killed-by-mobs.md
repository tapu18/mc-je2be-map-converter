# 擬似プレイヤーが湧いたモブに倒されると操作が届かなくなる（#1262）

BDS 1.26.70.3 で 2026-12-24 に測った。対象は [tier3-craft-list.servers.test.ts](../../../poc/crafting-recipes/tier3-craft-list.servers.test.ts) が変換する平地のワールドと、その中の擬似プレイヤー（アドベンチャー、難易度 easy）。`entityHurt`・`entityDie` と周囲のモブを記録する一時的なコードを足して実行した。この記録用のコードは残していない。

| 変換元の `spawn_mobs` | 条件 | 結果 |
| --- | --- | --- |
| true（既定） | 変換直後の時刻（朝） | スライムと動物が 40 ブロック以内に湧いた |
| true（既定） | 時刻を 18000 にする | 3 回とも敵対モブに攻撃され、うち 2 回は擬似プレイヤーが倒された（ゾンビ、クモ） |
| false | 時刻を 18000 にする | 1 回、約 1,300 tick の間、60 ブロック以内にモブが湧かず、全段階が期待どおり |

- Java の検証サーバーは `spawn-monsters=false` で動くが、変換したワールドの BDS では敵対モブが湧く。擬似プレイヤーを長く動かすテストは、変換元のワールドで `gamerule spawn_mobs false` にする。変換後の `doMobSpawning` も false になる。
- `applyDamage` で倒した擬似プレイヤーは、60 tick 後も復活せず、`isValid` は true、体力は 0、持ち物は空だった。その後も `container.addItem` は効く。
- 倒された後は `useItemOnBlock` と `useItemInSlot` が false を返し、`playerInteractWithBlock`（before）と `itemUse`（after）は届かない。持ち物を渡し直すと、見かけは「操作が届かず材料が残った」形になる。
