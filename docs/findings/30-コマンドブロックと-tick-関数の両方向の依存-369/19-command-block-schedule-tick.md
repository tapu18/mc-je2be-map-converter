# コマンドブロック・保留値・schedule・tick 関数の相互依存（#19）

[command-block-schedule-tick](../../../scenarios/datapack/command-block-schedule-tick.json) は、#369 の両方向の依存に、コマンドブロックからの `schedule function … 1t append` を加えた。反復チェーンの第4回の起動までを、Java 26.3 の [正解データ](../../../scenarios/datapack/command-block-schedule-tick.java.json) と BDS 1.26.66.1 で比較した。起動直後は tick 関数を待機させる配置である。

## #440 修正前の比較（5918275）

- Java は最初のコマンドブロックの後、各 tick で tick 関数 → 予約した関数 → コマンドブロックの順に記録した。予約した関数は `#tick` の 1・2・3 を読み、次のコマンドブロックもその値を `scheduledTick` として読んだ。
- BE はコマンドブロック → 保留スコアの投影 → 予約した関数 → tick 関数の順だった。予約した関数が読む `#tick` は 0・1・2、後続のコマンドブロックの `scheduledTick` も 0・1・2 になった。tick 関数が読む `#scheduled` は Java の 0・1・2 に対し BE は 1・2・3 だった。起動直後だけでなく稼働中にも差が続く。
- チェーン後半の `chained`、投影後の `#block`・`#copy`、storage の `mark` は一致した。予約した関数と tick 関数の双方が読む `#block`・`mark` も各回 1・2・3 で一致した。BE の観測は `tick-end`（第4回のチェーンの後、次の schedule・tick 関数の前）で行った。

根拠：`packages/bridge/src/scenario/scenarios.servers.test.ts` の `scenario datapack/command-block-schedule-tick`。最初の比較は、`scores.dep.#scheduledTick` と `storage.m2:dep.trace` の2項目で失敗した。この2項目だけを #440 の既知差分として記録した。以下はその修正後の再検証である。

## #440 修正後の再検証（2026-12-03）

#440 の修正を含む main（`ece17b1`）を取り込み、上記2項目の `knownDiffs` を削除して Java 26.3 / BDS 1.26.66.1 で3回連続照合した。Java の正解 JSON は変更せず、毎回、必須観測2件が一致し、既知差分・説明のない差分・比較不能・不足はいずれも0件だった。

- 両版の trace は、最初のコマンドブロックの後、tick 関数 → 予約関数 → 次のコマンドブロックの並びで一致した。予約関数が読む `#tick` と、後続コマンドブロックが読む `scheduledTick` はともに1・2・3、tick 関数が読む `#scheduled` は0・1・2だった。
- チェーン後半の `chained` は1・2・3・4、tick 関数と予約関数が読む `#block`・storage の `mark` は1・2・3で一致した。最終観測では `#block = #copy = 4`、`#tick = #scheduled = #scheduledTick = 3`、storage の `mark = 4` となり、ワールドのスコアとstorageの全内容も一致した。
- 関連する `datapack/command-block-tick`、`datapack/delegated-entity-reads`、`convert/deferred-block-reads`、`convert/deferred-success` も各1回照合し、すべて完全一致した。委譲後のエンティティ・ブロックの読み取り、失敗した kill の条件付き処理と `store success`、共有スコアを読む別チェーンを含む。

再現：`JE2BE_SCENARIO_IDS='["datapack/command-block-schedule-tick"]' npm run test:servers -- packages/bridge/src/scenario/scenarios.servers.test.ts` を3回実行する。関連4件は同じ環境変数の配列に指定する。保留中のスコアが BE に未投影でも後続の起動から読めること、tick 関数より前の投影、ネイティブのスコア変更との混在は、既存の `packages/runtime-host/src/pending.data.test.ts` も通した（`npm run check`: 79ファイル・539テスト成功）。起動直後の tick 関数の待機は修正前と同じで、任意の別チェーンやギミック全般の同等性を示す試験ではない。
