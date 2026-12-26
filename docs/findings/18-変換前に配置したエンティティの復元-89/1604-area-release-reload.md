# 一時領域を外した直後の読み直しで、エンティティが現れない（#1604）

BDS 1.26.71.1、`@minecraft/server` 2.11.0、プレイヤーなし。許諾作品「巻き戻しサテライト ver1.4」（作者 Sukyakura）の変換済みワールド（保存エンティティ 482 体、保存済み `forceload` は 4×4 チャンクの 1 領域）の新しい写しを、2026-12-26 に繰り返し起動した。

## 直す前

ランタイムは 482 体を置いた一時領域（`je2be_entity_init`）を外し、1 tick 後に同じ場所を含む `je2be_saved_forceload_0` を作っていた。

| 確認したこと | 結果 |
| --- | --- |
| 領域を外す直前のエンティティ | 毎回 482 体。配置は失敗していない |
| 外した後 | 2〜3 tick 後に全員の `entityRemove`、さらに約 2 tick 後に `entityLoad` が届く |
| 60 回の起動 | 3 回で、1 チャンクの 5 体だけに `entityLoad` が届かず、477 体で始まった。20 tick 目も同じ |
| 別の実行で、欠けた回（5 回目の起動）を続けて観測 | 99 tick 後も現れない。BDS を再起動すると、その 5 体は読み込まれた（保存データには残っている） |

欠けた回のログ（`total` は保存エンティティの数、見出しの数字は tick）：

```
19 release                          total 482（チャンク 0,3 に 5 体）
20 create  je2be_saved_forceload_0  total 482
24 created je2be_saved_forceload_0  total 477（チャンク 0,3 は 0 体）
44 begin20 loads=477 removes=482    total 477
--- 再起動
132 created je2be_saved_forceload_0 チャンク 0,3 に 5 体
```

`createTickingArea` の完了は、エンティティが読み込まれたことを保証しない。

平坦ワールドで、4×4 チャンクに防具立てを 30 体ずつ置き、領域を外して 1 tick 後に作り直す操作を 1 回の起動の中で 221 回繰り返しても、欠けは起きなかった。起きる条件は絞り込めていない。

## 直した後

保存済み `forceload` の領域を復元の前に作り、復元用の矩形どうしがチャンクを共有するときは、次の領域を読み終えてから前の領域を外す。

| 確認したこと | 結果 |
| --- | --- |
| 同じ作品の 60 回の起動 | 60 回とも 20 tick 目に 482 体。表示体と乗っている村人も 60 回とも見えた |
| 起動から 20 tick 目までの `entityLoad`・`entityRemove` | 60 回とも 0 件。読み直し自体が起きない |

復元中に読み直しが起きないことは、`packages/runtime-host/src/restore.servers.test.ts` の `never releases a chunk that is loaded again by the next rectangle or a saved forceload area (#1604)` で確かめる。
