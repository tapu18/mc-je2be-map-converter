## コマンドブロック・保留値・schedule・tick 関数の相互依存（#19）

[command-block-schedule-tick](../../../scenarios/datapack/command-block-schedule-tick.json) は、#369 の両方向の依存に、コマンドブロックからの `schedule function … 1t append` を加えた。反復チェーンの第4回の起動までを、Java 26.3 の [正解データ](../../../scenarios/datapack/command-block-schedule-tick.java.json) と BDS 1.26.66.1 で比較した。起動直後は tick 関数を待機させる配置である。

- Java は最初のコマンドブロックの後、各 tick で tick 関数 → 予約した関数 → コマンドブロックの順に記録した。予約した関数は `#tick` の 1・2・3 を読み、次のコマンドブロックもその値を `scheduledTick` として読んだ。
- BE はコマンドブロック → 保留スコアの投影 → 予約した関数 → tick 関数の順だった。予約した関数が読む `#tick` は 0・1・2、後続のコマンドブロックの `scheduledTick` も 0・1・2 になった。tick 関数が読む `#scheduled` は Java の 0・1・2 に対し BE は 1・2・3 だった。起動直後だけでなく稼働中にも差が続く。
- チェーン後半の `chained`、投影後の `#block`・`#copy`、storage の `mark` は一致した。予約した関数と tick 関数の双方が読む `#block`・`mark` も各回 1・2・3 で一致した。BE の観測は `tick-end`（第4回のチェーンの後、次の schedule・tick 関数の前）で行った。

根拠：`packages/bridge/src/scenario/scenarios.servers.test.ts` の `scenario datapack/command-block-schedule-tick`。最初の比較は、`scores.dep.#scheduledTick` と `storage.m2:dep.trace` の2項目で失敗した。この2項目だけを #440 の既知差分として記録した。既知差分を許容した成功を #19 の完了とは扱わず、順序修正後には差分指定を削除して再検証する。
