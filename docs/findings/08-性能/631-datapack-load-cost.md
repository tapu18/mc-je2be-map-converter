# 変換したデータパック関数の起動時読み込み（#631）

2026-12-07、BDS 1.26.66.1、安定版 `@minecraft/server` 2.11.0。根拠は `poc/datapack-load-cost/results-main.json`（8規模×3回）と `results-212mb.json`（1回）。計測コードと製品のコミットは `e80d6b7`（結果の `environment.revision`）。

## 環境と方法

- CPU: 11th Gen Intel(R) Core(TM) i5-11400 @ 2.60GHz、論理CPU 12、メモリ 8,243,036,160 bytes。OS: linux 5.15.167.4-microsoft-standard-WSL2、Node v24.13.1。
- 配布マップの文面を使わない合成 JE データパックを製品の `collectDatapacks` で変換し、製品の `writeInitPack` で初期化パックを作った。`scripts/datapacks.js`・`data.js`・`main.js` は製品が出すものと同じ。
- 行は6種類（score の operation、`execute as @a[scores=…] at @s if block … run`、storage の SNBT 代入、JSON 文の `tellraw`、`execute if score … run function`、ネイティブの `setblock`）の繰り返し。変換後の IR は1行あたり約1.6 KB（`datapacks.js` の大きさ÷行数）。配布マップの実測は約2.1 KB/行（`map-17` 21.25 MB / 10,244 行、Issue 本文）。
- 1関数12行（配布マップの比率に近い値）。13万行だけは変換器のパック内ファイル数の上限（10,000）を避けるため1関数15行。実行するのは `minecraft:load` と `minecraft:tick` の1行関数だけで、残りは読み込むだけ。
- 規模ごと・回ごとに新しい平坦ワールドとBDSプロセスを使った。プレイヤー0人。watchdog・メモリの設定は既定のまま（hang 10,000 ms、メモリ警告 100 MB、メモリ上限 250 MB）。
- 計時：パックの入口だけを計測用モジュールに替え、製品のモジュールを `datapacks.js` → `main.js` の順に import して間に印を置いた（各モジュールの評価前後）。`loadDatapacks` の時間は製品が出すログ `[je2be] datapacks loaded: N functions in X ms`。初回 tick は、tick 関数が加算した偽プレイヤーのスコアを別のインターバルが見つけた時刻。`Date.now()` で分解能 1 ms。「起動→スクリプト開始」はNode側でBDSを起動する直前（ワールドの複製を含む）から、最初のモジュール評価までで、全モジュールのコンパイルを含む。
- メモリは初回 tick（または初期化失敗）の時点の BDS プロセスの `/proc/<pid>/status` の `VmRSS`。

## 結果

時間の単位は ms。3回の値を `/` で並べた（13万行は1回）。

| 行 | 関数 | `datapacks.js` | 起動→スクリプト開始 | `loadDatapacks` | worldLoad→初回tick | 起動→初回tick | RSS (MB) | 警告・失敗 |
| ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |
| 0 | 2 | 2 KB | 478/390/426 | 1/1/0 | 50/54/49 | 1158/1015/1132 | 412/412/413 | なし |
| 1,000 | 86 | 1.63 MB | 404/397/399 | 379/428/347 | 382/431/348 | 1474/1454/1323 | 416/418/419 | なし |
| 3,000 | 252 | 4.87 MB | 453/451/438 | 1175/1145/1141 | 1178/1147/1143 | 2258/2182/2179 | 430/428/429 | なし |
| 10,000 | 836 | 16.23 MB | 624/609/626 | 3670/3703/3595 | 3673/3706/3598 | 4928/4934/4888 | 472/471/470 | なし |
| 13,000 | 1,086 | 21.09 MB | 685/708/679 | 4863/4806/4828 | 4865/4808/4830 | 6208/6095/6175 | 490/487/490 | なし |
| 20,000 | 1,669 | 32.45 MB | 907/877/891 | 7400/7422/7262 | 7402/7425/7264 | 9045/8902/8779 | 534/530/534 | 毎回 `[Watchdog] High memory usage detected` |
| 25,000 | 2,086 | 40.56 MB | 1038/995/950 | 9300/9303/9061 | 9302/9306/9063 | 10968/10898/10673 | 564/562/563 | 毎回 `[Watchdog] High memory usage detected` |
| 30,000 | 2,502 | 48.68 MB | 1151/1098/1089 | — | — | — | 571/579/576 | 毎回 初期化失敗、hang 10809/10792/10786 ms、**サーバー停止** |
| 130,000 | 8,669 | 210.89 MB | 3503 | — | — | — | 584 | 初期化失敗、hang 12984 ms、**サーバー停止** |

失敗した回のログ（30,000行、3回とも同じ形）:

```
WARN] [Scripting] [je2be] initialization failed: InternalError: interrupted
ERROR] [Scripting] [Watchdog] 10809 ms hang detected in 'je2be init'
ERROR] [Scripting] [Watchdog] Unhandled critical exception of type 'Hang' in behavior pack 'je2be init'
INFO] [Scripting] Watchdog shutting down server
```

- `loadDatapacks` は行数に比例し、QuickJS で約 0.37 ms/行（13,000行 4,830 ms、25,000行 約 9,220 ms）。同じデータの Node V8 では 13,000行 570 ms、25,000行 1,119 ms で、QuickJS は約8倍遅い（`nodeLoadMs`）。
- `loadDatapacks` は `worldLoad` 後の初期化の中で1回の同期処理として走り、worldLoad→初回 tick のほぼ全部を占めた（差は 2〜3 ms）。
- `datapacks.js` のモジュール評価（オブジェクトの生成）は 0〜6 ms。モジュールのコンパイルは「起動→スクリプト開始」の0行との差に入り、21 MB で約 +270 ms、48.7 MB で約 +680 ms、210.9 MB で約 +3,080 ms。この段階では watchdog の警告は出なかった。
- 30,000行以上では、watchdog の hang 閾値（既定 10,000 ms）を超えた初期化が中断された。既定の `script-watchdog-enable-shutdown=true` により **BDS が停止した**。ランタイムは1 tick も動かなかった。
- 20,000・25,000行ではスクリプトのメモリ警告（既定 100 MB）が出たが、メモリ上限（250 MB）による停止は起きなかった。210.9 MB でも上限による停止はなく、hang による停止が先に起きた。
- BDS プロセスの RSS は 0行の約 412 MB から、21 MB で +78 MB、48.7 MB で +165 MB、210.9 MB で +172 MB（初期化は途中で中断）。

## この測定の範囲

- 合成行は約1.6 KB/行で、配布マップ（約2.1 KB/行）より短い。費用が行数と IR の大きさのどちらにどれだけ比例するかは分けて測っていない。
- 計測は BDS（Linux、上記の CPU）だけ。スマホや Windows のクライアントで1人で遊ぶ場合の watchdog の既定値と処理速度は測っていない。
- 関数を実際に実行する費用（毎 tick の解釈）は #583 の範囲で、ここでは測っていない。
