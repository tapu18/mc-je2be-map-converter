# check ジョブの 5 秒時間切れと、1 万件の上限テストの費用（#767）

2026-12-07 に実測した。

## 落ちた回の時系列（job 146376912600、PR #766 の初回）

- `vitest run` の開始は 03:28:23.5Z。並列数 3（GitHub Actions の公開リポジトリのランナーは 4 vCPU）で、最初の約 12 秒に動いていたファイルは `runner.test.ts`・`command-chains.test.ts`・`converter/src/datapacks.test.ts` の 3 つ（各ファイルの終了時刻と所要時間から逆算）。
- 落ちたのは、手元では数 ms で終わるテスト 2 件。
  - `command-chains.test.ts` の「reports native, runtime and unsupported chains at their Java coordinates」は 8,335 ms かかった。手元では 47 ms。
  - `datapacks.test.ts` の「#629」のテストは 7,521 ms かかった。手元では 8 ms。
- 同じ時間帯に、別プロセスの `runner.test.ts` の最初のテスト（refunds pushed progress …）も 16,096 ms かかった。他の 44 回の check ジョブでは 3,086〜5,652 ms だった。
- PR #766 で足した 1 万件のテスト（`rejects more entries than the limit` 563 ms、`applies the same file count …` 709 ms）は、同じファイル内で #629 のテストより後に順に動いた。このため、落ちたテストと同時には動いていない。`syntax-datapacks.test.ts` の 1 万件のテストは 03:28:41Z に終わったファイルの中にあり、停止した時間帯の後に動いた。

別々のプロセスで動く 3 ファイルが同じ時間帯にまとめて数倍〜千倍遅くなっている。このため、テストの中身ではなくランナー全体が数秒止まったと推定する（前提：Vitest の各ファイルは別プロセスで動き、互いの処理を待たない）。止まった理由（ホストの I/O、CPU の割り当てなど）はログからは区別できない。

## 頻度

`gh run list --workflow ci.yml --limit 60` の全試行から check ジョブ 45 件のログを集計した（job 146272249575〜146609655678）。`command-chains.test.ts` と `#629` のテストが時間切れになったのは、上の 1 件だけだった。

同じ期間に、別の時間切れが 4 件あった（`tools/compatibility-registry.test.ts` の台帳再生成、5,426〜7,844 ms）。こちらはテスト自体が 2.5〜4.4 秒かかって時間の余裕がないもので、#779 で扱う。

手元（論理 CPU 12）で `taskset -c 0-3 npx vitest run --maxWorkers=3` を 2 回実行しても再現しなかった。2 回とも失敗 0 件だった。

## 1 万件の上限テストの費用と対処

PR #766 で、上限 `ZIP_MAX_FILES = 10,000` を超える 10,001 件の ZIP とフォルダを作るテストが入った。その後 CI の `converter/src/datapacks.test.ts` の所要時間は、毎回 50〜209 ms から 1,486〜2,543 ms に増えた（上の 45 件の集計）。停止の直接の原因ではないが、check ジョブの全回に I/O と CPU の負荷を足している。

対処として、`readDatapackZip`・`readDatapackDirectory`・`extractDatapackZip`・`copySyntaxDatapack` に上限（`ZipLimits`）を渡せるようにした。製品の既定は `ZIP_MAX_FILES`・`ZIP_MAX_BYTES` のまま変えていない。テストでは件数の上限を 3 にし、境界の両側（3 件なら読める、4 件なら拒否）を確かめる。

| テストファイル（手元、`npx vitest run` の全体実行） | 変更前（`10d1ba5`） | 変更後 |
| --- | ---: | ---: |
| `packages/converter/src/datapacks.test.ts` | 2,471 ms | 205 ms |
| `packages/bridge/src/syntax-datapacks.test.ts` | 1,774 ms | 66 ms |

ランナー全体の停止そのものは、テスト側からは防げない。時間切れを延ばして隠すことはしない。

## 変更後の CI（PR #780、run 47817271105）

check ジョブを 3 回流した（試行 1〜3、job 146622517216・146628803996・146630481704）。3 回とも 897 件すべて通った。

| 試行 | `command-chains.test.ts` | `converter/src/datapacks.test.ts` | `syntax-datapacks.test.ts` |
| --- | ---: | ---: | ---: |
| 1 | 140 ms | 160 ms | 30 ms |
| 2 | 99 ms | 198 ms | 65 ms |
| 3 | 102 ms | 150 ms | 23 ms |

`datapacks.test.ts` は #766 より前の水準（50〜209 ms）に戻った。ランナー全体の停止は 45 件中 1 件の頻度で起きる。このため、3 回の成功だけで停止が再び起きないとは言えない。
