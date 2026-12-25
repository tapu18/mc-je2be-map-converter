# 関数の毎tick解釈費用（#583）

配布マップ由来の文字列を使わない合成JE datapackを `collectDatapacks` で変換し、製品の `loadDatapacks` → `RuntimeSession` → `runTick` → `commitState` で実行する。`results.json` は #583 の基準値、`results-entity-663.json` は #663 のエンティティ費用の分解、`results-647.json` は @s の直接参照を導入した #647 の再計測、`results-648-before.json` / `results-648-after.json` は #648 の改善前後（同じ計時境界で記録）。`results(-entity)-675-before.json` / `-675-closure.json` / `-675-after.json` は #675（エンティティ属性を使うときだけ読む）の改善前・試作・改善後。`results-entity-677-before.json` / `-677-after.json` は #677（スコア投影の偽プレイヤー照合）の改善前後。

```sh
node tools/agent-runner/prepare.ts
# 9条件 × 既定上限の1tick試行と全行実行 × 独立したBDSプロセス3回。results-<ラベル>.json に保存する
node poc/function-tick-cost/record.ts 682-after 3
# CIと同じ意味的な検証（50行・0体、#1364 より前の分岐上限 250 の前後、上限で止まる 800行・200体と、分岐の上限を外して時間の上限だけで止める 1,600行・200体の `guarded`。既存の結果ファイルを変更しない）
npx vitest run --config vitest.servers.config.ts poc/function-tick-cost/tick-cost.servers.test.ts
```

`results-<ラベル>.json` に各回の環境・全raw sample・集計・警告・実行結果を保存する。途中の結果とサンプル以外のBDSログは `servers/function-tick-cost-<ラベル>-{1,2,3}.json[.log]` に残す。成功した回だけを集約する。記録は `compact.ts` の形式で、各回を1行の JSON にし、`samples` の配列を `{fields, rows}` の列形式にする（#685。情報は落とさず、`expandRecord` で元の形に戻る。整形済みで全展開していたころは1ファイル最大1.4MB・数万行だった）。既存の記録も同じ形式に変換済み。新しい平坦ワールド・BDSプロセスを各回で作り、条件間でエンティティ、objective、動的プロパティを消す。固定のJE文法はテストで準備する。

- 50/200/800行、エンティティ0/50/200体の直積。プレイヤーは0人。石の床にarmor standを1ブロック間隔で置き、すべてに `bench` タグを付ける。ロード済み範囲内のみ。5行ごとに operation、score条件、`as @e[tag=bench] at @s if block … run scoreboard players add @s`、storage変更、ネイティブsetblockを1行ずつ繰り返す。`method.mix` は基底5行を記録している。setblockは生成時にiron/goldを交互にして毎回変更する。各条件で `@e[tag=bench]` が全fixtureエンティティに一致する。
- objectiveは1つ、fake holderは3つ、エンティティごとのscore、storageはint 1値、schedule時計は通常どおり毎tick進む。storageの代入値は同じだがscoreとscheduleは変わる。確定処理の版は記録ごとのコミットを参照する。#401の大きな保存状態の再現ではない。
- まず製品の既定予算で各条件を1tick試す。停止した場合は `defaultBudget.verified.completed: false` とエラー、停止までの時間・呼出し数を保存する。次に全行の費用を測る `extended` では、PoCの計測ラッパー内だけ分岐上限を200000にし、経過時間のガードを外す（命令100000・深さ128は既定のまま）。
- 全行実行の小負荷（0体）は10tickウォームアップ＋60tick。50体は1＋3tick、200体はウォームアップなしの1tick。重い条件で長時間の採取を避けるため。各条件を別プロセス3回で測る。重い条件のp95は事実上最大値であり、安定状態の分位や長期の揺れを示さない。条件順は固定（0→50→200体、50→200→800行）。
- #682 の変更後は BDS の watchdog 設定を保ったまま計測する。50行・24体と25体（分岐 241・251。#1364 より前の上限 250 の前後で、今はどちらも完走する）を追加し、停止時は直前の成功 tick の確定値が残ることも確かめる。分岐上限だけを広げる `guarded` も測る（tick の上限を 4,000 ms にした #1511 から 1,600行・200体。以前の記録は800行・200体）。旧記録の `method.hangThresholdMs` が300000の場合は、取得時に hang 閾値を一時変更している。実測値と再現コミットは [#682 の記録](../../docs/findings/08-性能/682-tick-budget.md)を参照。
- PoCのesbuildプラグインだけで計時を挿入し、境界が見つからなくなれば失敗する。`selectEntities` 全体（ホストの列挙、BE APIでの属性読み出し、絞り込みを含む）、`runCommand` 呼出し、中核 `executeCommand` 全体、その `beforeNative` 射影コールバック、#648で追加した `prepareExecute`（拒否判定とexecute modifierのコンパイル。キャッシュ後は参照を含む）・`terminalRoute`（終端の振り分け）・ホストの `executeNative`（`runCommand` を含むnative命令の組み立て全体）を `Date.now()` で測る。解像度1ms、ラッパー・計時の費用とGC・OSの揺れを含む。負の残差、呼出し回数の不一致、tick番号の飛びは失敗する。
- `coreMs = commandMs - selectorMs - nativeMs - beforeNativeMs`。これは解釈・条件評価・ブロック読み・nativeの前処理などの残差。`prepareMs`・`routeMs` と、`executeNativeMs - nativeMs`（native命令の組み立て）はこの残差の内数。`hostMs` はtick全体から中核と確定を引き、beforeNativeを戻したもの（同期、スナップショット、スコア射影、schedule・advancement処理）。`totalMs = selectorMs + nativeMs + coreMs + hostMs + commitMs`。各部の分位値は加算できない。
- 1tick1回実行。初期化、変換、初回確定、結果のログ出力、復元確認は計時外。直前のコールバックからの実時間 `intervalMs` も保存するが、最初のsampleには初期化やwarmupからの遷移が入る。Script以外のBDS全体のtick費用やディスク同期、クライアントの費用は測らない。
- 記録モードでは最後に、同じsetblockを `execute in … positioned … rotated … anchored … run` を前置きした形と前置きなしの形で各4000回 `runCommand` し、所要時間を `nativeCost` に保存する（#648）。
- 各tickのselector呼出し数は `行数/5 × (1 + 2×体数)`、runCommandは `行数/5` と検証。全行実行では最後にfake holderと全エンティティのscore、ブロック、storageと保存復元を検証する。既定上限での停止は確定を行わずセッションを停止する。性能の固定閾値は合否条件にしない。

測定値の限界と50ms予算への評価はfindingsとIssue #583を参照。

## #663 エンティティ多数の費用の分解

```sh
# API の単価と段ごとの差分 × 独立したBDSプロセス3回。results-entity-<ラベル>.json に保存する
node poc/function-tick-cost/record-entity.ts 663 3
# CIと同じ検証（50体・全一致と1/10一致、既存の結果ファイルを変更しない）
npx vitest run --config vitest.servers.config.ts poc/function-tick-cost/entity-cost.servers.test.ts
```

`entity-probe.ts` を同じ方式で変換した合成データパックと一緒にバンドルする。記録は50・200・800体 × 一致数（全数・1/10・1体）、CI は50体 × 全数・1/10。armor stand を生成順に30列で並べ、`m` タグを生成順に均等に散らして付ける。hang 停止閾値は変えない。

- `je2be:entity-api`：BE API と製品のホスト・中核の1段を、1 tick に1種類ずつ繰り返して測る（1体ずつは約20,000回、1呼出しは最低20回）。`runCommand.setblockAfter*` は直前の処理を計時外にし、setblock だけを1回ずつ測って合計する。最後に `getEntities({tags})` と全列挙の並び、同じ tick 内の生成・タグ変更・削除・移動の見え方を記録する（観測値で、合否にしない）。
- `je2be:entity-tick`：同じ行を10行並べた関数を `runTick` → `commitState` で実行する。変種は `enum`・`as`・`at`・`block`・`self`・`score` と、score の行と setblock を交互に並べた `native`（行は結果 JSON の `method.variants`）。分岐上限は計測内だけ200,000。50・200体はウォームアップ1＋5 tick、800体は1＋3 tick。
- 計時：esbuild で `selectEntities`（`@s` とそれ以外に分ける）、`executeCommand`、ホストの `snapshot`・`project`・`executeNative`・`runCommand` を包む。ホストの `entities`・`entityById`・`matchBlock`・`readBlockCandidates` とセッションの `syncScores` はプローブで実体を包む。`coreRestMs = commandMs - selectorAllMs - selectorSelfMs - matchBlockMs - readBlockMs - executeNativeMs`、`hostRestMs = tickMs - commandMs - syncMs - snapshotMs - projectMs`。
- #676 で `je2be:entity-api` に `readBlock.*`（新しく取得したブロックに読み取りの BE API を1段ずつ足す計測と、JS だけの段）と製品の `host.matchBlock` を加えた。
- 各 tick の `@e` 10回、`@s` の回数、`runCommand` の回数と、最後に `#c`・タグ付きエンティティのランタイムと BE のスコア・体数を検証する。性能の閾値は合否にしない。
