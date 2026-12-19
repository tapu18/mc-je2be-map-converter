# 毎 tick の状態確定費用（#401、#573）

BDS 内で製品の `commitState` を呼び、前後の `Date.now()` 差を計測する。
製品の保存形式・処理・確定頻度は変更しない。#401 は改善前（`results-{1,2,3}.json`）、#573 は変更の印とメモリ上の保持を入れた後（`results-573-{1,2,3}.json`）、#877 は時計だけが進む tick の確定を軽くする前（`results-877-before.json`）と後（`results-877-{1,2,3}.json`）の記録。

```sh
npm run build:pack
JE2BE_COMMIT_COST_OUTPUT=poc/state-commit-cost/results-573-1.json npx vitest run --config vitest.servers.config.ts poc/state-commit-cost/commit-cost.servers.test.ts
# results-573-2.json、results-573-3.json に変えて、他のテストを走らせずにもう2回実行する
```

CI は結果ファイルを変更せず、同じ測定と意味的な検証を実行する。性能に固定の合否閾値は置かない。

- 新規の平坦ワールド・BDSプロセスを実行ごとに作る。プレイヤーはいない。各ケース前に、このPoCパックの動的プロパティを消す。
- 空、12 objectives × 18保持者 + 45,060バイトNBT、120 × 180のスコアのみ、450,609バイトNBTのみ、両方の5段階。
- storageがある3段階は「変更なし」と「毎tick counterのみ0/1交互に変更」の両方を測る。counterは `state.storage.writable` から変える（ランタイムの storage 命令と同じ経路。#573 の変更の印が付く）。
- 9番目の `small-schedule`（#573）は、小の状態で遠い将来の予約を1件置き、毎tick `advanceTick` で schedule の時計を進める。スコアと storage は変えない。10番目の `scores-schedule`（#877）は、120 × 180 のスコアで同じことをし、索引の大きさの影響を見る。
- storageはASCIIの合成エンティティレコード（小150件、大1,500件、id・health・data）と端数調整用padding。サイズは名前が空のJEルートcompoundをNBTエンコードした**非圧縮バイト数**。配布マップは参照も転載もしない。実マップの木構造・値・更新パターンを再現したものではない。
- 初回確定・fixture生成・値の変更・ログ出力・復元検証は `commitState` の時間に含めない。プロパティAPI呼び出しの計数ラッパーの費用は含む。
- 各ケース10 tickウォームアップ後、1 tick 1回、100 tick採取。タイマーの分解能は1ms。中央値とp95は昇順のnearest-rank。
- `system.currentTick` の差が常に1であることを検証し、コールバック間の実時間も記録する。tickが遅くなっても計測回数を減らさない。
- `small-schedule` と `scores-schedule` 以外は score・storageのみを区別して測るためscheduleは0のまま。コマンド実行時間は含まない。
- 動的プロパティのget・set・削除の回数、書いた単位（世代とslotの組）の数、`commitState` の内訳（読み戻し・直列化・分割・書き込み・削除のms）を記録。全ケースでgetがmarkerの1回であること、変更なしで書き込みがないこと、scheduleの時計だけが進むケースで書き込みが時計の1回だけで削除がないこと（#877）、変更ありで書いた単位が1つだけであること、最後に同じBDSプロセス内で `restoreState` により全score・storage・scheduleが復元できることを検証する。
- JS内の経過時間であり、BDS全体のCPU時間、ディスクへの同期完了時間、実機クライアントの性能を示すものではない。GC・OSのスケジューリングを含む。

根拠は `results-{1,2,3}.json` の環境情報・各tickのraw sample・集計値。実測の説明は `docs/findings/08-性能/401-state-commit-cost.md`（改善前）と `docs/findings/08-性能/573-state-commit-cache.md`（改善後）に記録する。
