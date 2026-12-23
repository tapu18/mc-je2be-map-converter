# Java の銅ゴーレムは足元が空気でないと像にならない（#1292）

Java 26.3（Carpet）で 2026-12-23 に測った。[statue-block.ts](../../../poc/copper-golem/statue-block.ts) と[結果](../../../poc/copper-golem/results.statue-block.json)。

[#1136](1136-copper-golem.md) の像の手順と同じ配置（蝋引きの銅のチェストから紙を取らせる）で、紙を取った直後に `NoAI` を書き、`weather_state` を `oxidized` にして最大 3,000 tick 見た。

| 止めた位置 | 体数 | 像になった | 像になるまで |
| --- | --- | --- | --- |
| 床（`Pos[1]` = -60.0、足元は空気） | 39 | 39 | 500 tick 以内（100 tick おきに確認） |
| 元のチェストの上（`Pos[1]` = -59.125、足元は `waxed_copper_chest`） | 1 | 0 | 3,000 tick たっても像にならない |

- 紙を取った直後のゴーレムは、ときどき元のチェストの上に立っている。結果に記録した 40 体では 1 体だった。記録前に同じ手順で一時的に測った 30 体では 5 体で、その 5 体も 3,000 tick 像にならなかった。
- `NoAI` を書かずに置くと、チェストの上のゴーレムは 6〜7 tick で床に降りた。一時的な診断で 2 体を測った。
- [#1136](1136-copper-golem.md) の「`NoAI` で止めていても 6,000 tick 以内に像になる」は、足元が空気のときに限る。`java.servers.test.ts` は、像の手順で `NoAI` を書く前に足元が空気になるまで待つ（CI で 6,000 tick 像にならずに落ちた。#1292）。

バイトコード（`CopperGolem.updateWeathering`・`canTurnToStatue`）では、`oxidized` の個体について毎 tick「`blockPosition()` のブロックが空気」かつ `nextFloat() <= 0.0058` のときに像にする形だった（未確認：読んだだけ。上の実測と食い違わない）。
