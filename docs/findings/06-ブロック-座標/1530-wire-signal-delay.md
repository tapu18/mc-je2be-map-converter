# 押された感圧板を置いてから、隣の粉に信号が届くまでの tick（#1530）

BDS 1.26.71.1、`@minecraft/server` 2.11.0 で 2026-12-26 に測った。根拠は [pressure-plate.servers.test.ts](../../../poc/pressure-plate/pressure-plate.servers.test.ts) と [results.json](../../../poc/pressure-plate/results.json) の `wireDelay`。

レッドストーンの粉を置き、同じ tick に隣へ `setblock` で `redstone_signal` が 1 か 15 の感圧板を置いて、粉の `redstone_signal` を毎 tick 読んだ。

| 置いた tick（`system.currentTick`） | 回数 | 粉が 0 でなくなるまで |
| --- | ---: | ---: |
| 偶数 | 8 | 2 tick |
| 奇数 | 6 | 3 tick |

- 1 回の起動の中で 14 回測り、どの回も全 17 種の感圧板が同じ tick に届いた。感圧板の値（1・15）による差はない
- 届いた後は、20 tick 後まで値が変わらなかった
- `results.json` の `wireDelay` は、1 tick ずらして置いた 2 枚の結果（2 と 3）。偶奇と速さの対応が起動ごとに同じかは見ていないので、小さい順に並べて記録する

置いてから 2 tick 後に粉を 1 回だけ読むと、置いた tick によって 0 か届いた後の値になる。#1512 のテストが揺れたのはこの読み方による。粉の値は 3 tick より後に読む。
