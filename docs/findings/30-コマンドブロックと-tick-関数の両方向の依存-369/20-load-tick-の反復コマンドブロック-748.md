# load-tick の反復コマンドブロック（#748）

BDS 1.26.66.1 で、変更前の [load-tick シナリオ](../../../scenarios/datapack/load-tick.json) を二つの観測モードで実行した。ランタイムの第4 tick に確定済みの状態を読む `load-tick` では、`load` と tick 1〜4 の行があり、`block` 行はなかった。同じ入力を `tick-end` で観測すると、最初の `block` 行は `#tick = 6`、4回目は `#tick = 9` だった（各1回。`load-tick.ts` の `runBedrockLoadTick` と `runBedrockTickEnd`）。

シナリオでは最初のブロック起動で `#tick` を −1 から 0 にし、それまで tick 関数を待機させる。`tick-end` は初回を含む5回目の起動を観測する。検証には [`scenarios.servers.test.ts`](../../../packages/bridge/src/scenario/scenarios.servers.test.ts) の `scenario datapack/load-tick` を使い、Java 26.3 の正解データと `after_reload = []`、`load` 行、同じ番号の `tick` → `block` 4組（1〜4）、最終スコア `#tick = 4` を照合する。
