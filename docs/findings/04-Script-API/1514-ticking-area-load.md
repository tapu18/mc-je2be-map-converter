# `tickingarea add` の後、範囲の全チャンクが読めた tick から `fill` が効く（#1514）

BDS 1.26.71.1、平坦ワールドで測定した。`tickingarea add` を実行した tick を 0 とし、毎 tick、範囲の全チャンクの `Dimension.isChunkLoaded` と `getBlock`（各チャンクの角）、範囲全体への `fill … stone` の `successCount` を記録した。値が変わった tick だけを載せる。

| 範囲（x0 z0 x1 z1） | tick | 角 `[x0, 0, z0]` の `getBlock` | `isChunkLoaded` が真のチャンク | `getBlock` が返るチャンク | `successCount` |
| --- | --- | --- | --- | --- | --- |
| 0 0 63 63（1 回目） | 1 | なし | 0 / 16 | 0 / 16 | 0 |
| | 3 | あり | 16 / 16 | 16 / 16 | 1 |
| 0 0 63 63（2 回目） | 1 | なし | 0 / 16 | 0 / 16 | 0 |
| | 2 | なし | 11 / 16 | 11 / 16 | 0 |
| | 3 | あり | 16 / 16 | 16 / 16 | 1 |
| -16 0 31 31 | 1 | なし | 0 / 6 | 0 / 6 | 0 |
| | 2 | あり | 6 / 6 | 6 / 6 | 1 |
| 5 3 70 40 | 1 | なし | 0 / 15 | 0 / 15 | 0 |
| | 3 | あり | 15 / 15 | 15 / 15 | 1 |

- チャンクは複数の tick に分かれて読まれることがある。一部だけ読めた tick では、`fill` は何も置かない（[#1336](1336-fill-partly-loaded.md) と同じ）。
- どの範囲でも、全チャンクの `isChunkLoaded` が真になった tick の `fill` は 1 回で効いた。
- この 4 回では、角だけが先に読めた tick は出なかった。

## ブリッジの起動の待ち

`BedrockServer.start` と `restart` は、`tickingArea` にかかる全チャンクの `isChunkLoaded` が真になるまで待つ。根拠は `packages/bridge/src/ticking-area.servers.test.ts`（3 回成功）。

- 上の 3 つの範囲で、起動と再起動の直後に、範囲全体への `fill` が 1 回で効く。起動の直後は、端のチャンクだけへの `fill` も 1 回で効く。
- 角以外のチャンクを、ワールドの読み込みの 60 tick 後に読ませても、`start` の直後の `fill` が 1 回で効く。角の 1 チャンクだけを待っていた以前の `start` では、この試行の `successCount` は 0 だった。
