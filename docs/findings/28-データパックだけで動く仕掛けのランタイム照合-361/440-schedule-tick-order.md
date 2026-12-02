# schedule と tick 関数の実行順（#440）

Java 26.3 と BDS 1.26.66.1 を `packages/bridge/src/scenario/scenarios.servers.test.ts` で照合した。`runTick` を、保留スコアの投影 → 移したチェーン → tick タグ → 期限の来た schedule → 確定の順にすると、以下のシナリオが既知差分なしで一致した。Java の正解 JSON は変更していない。

- `datapack/schedule-tick-order`：load の 1t 後の予約は最初の tick 関数の後（tick 1）。tick の合間に入れた 1t 後の予約も次の tick 関数の後（tick 2）。
- `datapack/gimmick-door`：pulse は tick 2、open は tick 3、close と record は tick 4、再予約した pulse は tick 5。この順序とスコア・storage が一致した。
- #19 の PR #546 の `datapack/command-block-schedule-tick`：シナリオと Java 正解 JSON をコミット `5918275c6b631d7a41c9154bfc73a1dfa7370465` から検証用に一時配置し、knownDiffs を除いて比較した。`#scheduledTick` は 3 で、trace を含む全観測が一致した。保留スコアと storage の書き込みは tick 関数・予約関数から読み取れ、後続コマンドブロックが読む予約関数の結果も一致した。#19 のブランチやシナリオはこの PR では変更していない。

扉では tick 3 の tick 関数が作る 2t 後の予約が tick 4 に動く。tick タグの**前**に論理時刻を進めた試行では close が tick 5 となり、Java と一致しなかった。tick タグの後に従来の `scheduledFunctionCalls` で時刻を進める実装で上の結果が一致した。load の実行位置とスケジュールの保存形式は変更していない。

再現：上の3 ID を `JE2BE_SCENARIO_IDS` の JSON 配列で指定して、`npm run test:servers -- packages/bridge/src/scenario/scenarios.servers.test.ts` を実行する。#19 の2ファイルは上記コミットから配置し、シナリオの knownDiffs を削除する。
