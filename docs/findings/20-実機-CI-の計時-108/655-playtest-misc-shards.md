## playtest・misc の分割と実機ジョブの所要時間（#655）

秒数はすべて Actions のジョブ開始から完了まで（準備を含み、ランナー待ちは含まない）。

分割前の main の成功した CI 11 回（2026-12-12、run 48941415572〜48982370456）では、`playtest.servers.test.ts` を含む `bridge-2` が 574〜771 秒、`misc` が 453〜568 秒だった。720 秒の目安を超えたのは 3 回で、いずれも `bridge-2`。[run 48982370456](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/48982370456) の Vitest のログでは `playtest.servers.test.ts` だけで 580 秒（32 テスト、1 件 15〜24 秒）だった。

`playtest` を ID で 3 ジョブ、`misc` を所要時間で 2 ジョブに分け、シナリオを 1 ジョブ最大 10 件、`targetSeconds` を 300 秒にした [PR #923 の全件 CI](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/48986905221) はすべて成功した。`playtest` は最長 4 分 24 秒、`misc` は 3 分 55 秒と 5 分 6 秒、シナリオは最長 5 分 29 秒。最長は `full.servers.test.ts` だけを実行する `bridge-1` と、未分割だった `grammar` の 441 秒だった。この結果を受けて `grammar` も所要時間で分割した。

`full.servers.test.ts` は全区画を 1 ワールドで順に進める 1 テストで（[代表マップ](../../representative-map.md)）、ファイルやケースの単位では分割できない。同じ 11 回の main ではこのジョブは 417〜463 秒だった。

ファイルの所要時間は実行ごとに揺れる。`poc/state-commit-cost/commit-cost.servers.test.ts` は、起票時の run 47289346953 で 200 秒、run 48982370456 で 83 秒だった。所要時間表は 3 回の中央値を使う。
