### ランタイムの load・tick 起動（#235）

BDS 1.26.66.1 で `scenarios/datapack/load-tick.json` の変換済みワールドを起動し、ランタイムの第 4 tick の確定世代と BE の投影を観測した。Java 26.3 の正解と、`clock/#tick = 4`、空の `after_reload`、`load` の後に tick 1〜4 を記録した順序が一致した。反復コマンドブロックの 4 行が欠けた。変換済みブロックからランタイム関数を起動する経路は #236、コマンドブロック起点との相対順序は #19 で扱う。根拠は `packages/bridge/src/scenario/scenarios.servers.test.ts`。

`packages/runtime-host/src/startup.servers.test.ts` では、BDS の初回起動と同じワールドの再起動で、各起動の最初の `tick` が同じ tick の `schedule` によるスコア変更を読み取った。再起動の `load` は前セッションで確定したスコアと storage を読み取った。
