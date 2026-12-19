# 時計だけが進む tick の確定と、関数のないワールドの gametime（#877）

2026-12-19、BDS 1.26.70.3、Java 26.3。

## 環境と方法

- CPU は 11th Gen Intel(R) Core(TM) i5-11400 @ 2.60GHz（論理CPU 12）、メモリ 8,243,040,256 bytes、linux 5.15.167.4-microsoft-standard-WSL2、Node v24.13.1。
- [poc/state-commit-cost](../../../poc/state-commit-cost/README.md) を、変更前1回・変更後3回、ほかのテストを走らせずに順に実行した。各ケース 10 tick のウォームアップの後に 100 tick。
- 変更前は、`persistence.ts` だけを `4a05456` のものに戻し、テストの I/O の期待値を旧動作に合わせて測った。変更後は `persistence.ts` と `loop.ts` を変えたコミット（「Write only the logical clock on idle ticks and advance it without functions」）。
- `small-schedule`（目的変数 12 × 保持者 18 と NBT 45,060 B）と、追加した `scores-schedule`（120 × 180、storage なし）は、遠い将来の予約を1件置き、スコアと storage を変えずに schedule の時計だけを毎 tick 進める。

## 確定の実測

平均は 100 sample の平均（ms/tick）。`Date.now()` の分解能は 1 ms。I/O は get / set / 削除の回数で、変更後は全 sample で同じ値であることをテストが確かめる。

| ケース | 変更前の平均 | 変更後の平均（3回） | 変更前の p95 / 最大 | 変更後の p95 / 最大 | 変更前の I/O（平均） | 変更後の I/O |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| small-schedule | 0.87 | 0.50 / 0.77 / 0.22 | 2 / 2 | 1 / 1 | 1 / 3 / 2 | 1 / 1 / 0 |
| scores-schedule | 4.01 | 1.87 / 2.36 / 1.85 | 5 / 7 | 3 / 3–4 | 1 / 3 / 2 | 1 / 1 / 0 |
| 参考: scores-unchanged（時計も止まる） | 1.59 | 1.51 / 2.26 / 1.83 | 2 / 3 | 2–3 / 3–4 | 1 / 0 / 0 | 1 / 0 / 0 |

- 変更後の書き込みは `je2be:state:clock` の1回だけで、索引・marker・単位の書き込みと削除はなかった。
- `small-schedule` の平均は実行ごとの揺れが大きく、時間の差は 1 ms の分解能より小さい。確かな差は I/O の回数。
- storage の1値を変えるケース（`storage-changing`）は変更前 166.37、変更後 164.62 / 163.44 / 165.80 で、この変更の対象外（#796）。
- 変更前は1回だけの測定。配布マップ、プレイヤーのいる状態、ディスクへの同期は測っていない。

## 関数のないワールドの gametime

- [convert/gametime-no-functions](../../../scenarios/convert/gametime-no-functions.json) は、データパックの関数がないワールドを変換し、リピートのコマンドブロックの1回目と5回目の `time query gametime` の差を比べる。Java は 4。
- `loop.ts` を `4a05456` に戻した BDS では差が 0 だった（時計が進まない）。変更後の BDS では 4 になり、Java と一致した（3回とも成功）。

## 根拠

- 測定: [変更前](../../../poc/state-commit-cost/results-877-before.json)、変更後 [1回目](../../../poc/state-commit-cost/results-877-1.json)・[2回目](../../../poc/state-commit-cost/results-877-2.json)・[3回目](../../../poc/state-commit-cost/results-877-3.json)。
- 書き込みの途中失敗、再起動での時計と予約の復元、別の世代の時計を使わないこと、進捗の変更印は Node のテスト（`packages/runtime-host/src/persistence-cache.test.ts`）、再起動と強制終了は BDS のテスト（`restart.servers.test.ts`）で確かめた。
