## 解析できない命令・変換できない看板と書見台を含むコマンドブロックのチェーン（#760）

Java 26.3 と BDS 1.26.66.1 で、シナリオ [chain-skipped-blocks](../../../scenarios/convert/chain-skipped-blocks.json) を記録し、変換して照合した（`packages/bridge/src/scenario/scenarios.servers.test.ts`、3 回連続で一致。記録は `scenarios/convert/chain-skipped-blocks.java.json`）。

- x=2：インパルス `scoreboard players set #a1 cb 1`、チェーン `playsound random.orb @p ~~~ 5 1`（Java で解析できない）、条件付きチェーン `#a_cond`、無条件チェーン `#a_after`
- x=6：インパルス `scoreboard players  set #b0 cb 1`（二重空白で解析できない）、チェーン `#b1`、条件付きチェーン `#b2`
- x=10：インパルスで水没した看板を設置、チェーン `#c1`。x=14：インパルスで通電した書見台を設置、チェーン `#d1`
- Java では `#a1`・`#a_after`・`#b1`・`#b2`・`#c1`・`#d1` が 1 になり、`#a_cond` と `#b0` は設定されなかった。解析できないブロックはそのブロックだけが失敗し、後続の無条件ブロックは実行され、直後の条件付きブロックは実行されない
- 変換器は 4 本ともランタイムに振り分けた（`chainRoute: runtime`）。BE のスコア `cb` は Java と一致した

### 配布マップでの振り分け

`sample-map/` の 19 本（18 ワールド）を、変換器と同じ `collectDatapacks` と `prepareWorldCommands`（書見台の構造あり）で振り分けた（作業用スクリプト、コミットしていない。Java 版別文法は `npm run setup:grammars` で生成したもの）。コミット `667259b` で：

- 解析できない・看板・書見台のブロックを失敗として扱うことでランタイムに振り分けたチェーンは 13 本（290 ブロック）。失敗として扱うブロックは解析できないもの 36、書見台 4
- 解析できないブロックを理由に未対応のままの複数ブロックのチェーンは 1 本（2 個）。空でないブロックがすべて失敗するため、従来どおり未対応にした
