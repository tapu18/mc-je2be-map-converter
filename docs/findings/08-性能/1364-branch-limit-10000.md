# 分岐の上限を 10,000 にした後の停止と一致（#1364）

2026-12-24、BDS 1.26.71.1、Java 26.3、`@minecraft/server` 2.11.0。手元は i5-11400、メモリ 8 GB、WSL2。プレイヤーなし。BDS の watchdog は既定のまま。上限は差し替えず、製品の既定（分岐 10,000・tick の開始から 1,000 ms）で動かした。上限を決めた根拠は [#1242](1242-branch-budget.md)。

## 密結合シナリオ

`runTick` は仕掛けが動いた tick の範囲。分岐は 1 回の実行の最大。

| 体数 | 回数 | 最大の分岐 | `runTick`（ms） | Java との照合 |
| ---: | ---: | ---: | ---: | --- |
| 12 | 3 | 39 | 6–31 | 3回とも一致 |
| 83 | 3 | 252 | 8–143 | 3回とも一致 |
| 160 | 1 | 485 | 12–333 | 一致 |
| 256 | 1 | 773 | 23–401 | 一致 |

83体は、上限が 250 のときに止まっていた最小の体数。

## 上限で止まる処理

合成関数（[#682](682-tick-budget.md) と同じ 800行・200体、完走に 32,001 分岐）を動かした。どの回もランタイムは途中で止まり、復元した状態は直前の確定世代のままだった。

| 条件 | 回数 | 止まるまで（ms/tick） |
| --- | ---: | ---: |
| 製品の既定 | 6 | 819–1,004 |
| 分岐の上限だけを 200,000 に広げる（時間の上限で止まる） | 3 | 1,001・1,002・1,016 |

分岐の上限と時間の上限は、この処理ではほぼ同じところで効く。同じ関数の 50行・25体（251 分岐、以前の上限では停止）は、3回とも 1 tick 30 ms 以内で完走した。

## 大きな `fill` を続けて行う関数は 1,000 ms を超える

シナリオ `datapack/fill-volume` の `t:ice`（39,600 ブロックの `fill` 5 回と小さい `fill` 1 回）は、1 回の呼び出しに 1,109・1,143・1,932 ms かかった（2026-12-25、手元で 3 回）。同じ関数を tick の中や `je2be:run` から呼べば、時間の上限で止まる。この上限は以前からのもので、#1364 では変えていない。

期限を渡さない呼び出しにも 1,000 ms が付いたため、シナリオの `actions` を呼ぶ検証用プローブが CI で止まった（[実行](https://github.com/tapu18/silkport/actions/runs/51694871727/job/159802051762)）。`actions` は結果の照合が目的なので、プローブは 5,000 ms の期限を明示して渡す。

## 根拠

- 大きな `fill`：`packages/runtime-host/src/probe/runtime-actions.ts` で `execute` の前後の時刻の差を取った
- 12体・83体：`packages/bridge/src/coupled-tick/coupled-tick.servers.test.ts`。160体・256体：`node packages/bridge/src/coupled-tick/measure.ts 160 256`
- 上限での停止：`poc/function-tick-cost/tick-cost.servers.test.ts`
- 経路ごとの停止と、状態を確定しないこと（Node）：`packages/runtime-host/src/budget-paths.data.test.ts`、`packages/runtime-host/src/loop.data.test.ts`、`packages/bridge/src/runtime-branch-budget.data.test.ts`
