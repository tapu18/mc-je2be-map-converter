## 実行できない命令を含むコマンドブロックのチェーン（#747）

BDS 1.26.66.1 と Java 26.3 で、シナリオ [chain-undelegated-steps](../../../scenarios/convert/chain-undelegated-steps.json) を変換して照合した（`packages/bridge/src/scenario/scenarios.servers.test.ts`、3 回連続で一致）。

- x=2：インパルス `function t:effects` と後続のチェーン。関数には、BE に書き換えられない `particle minecraft:end_rod ~ ~ ~ 0 0 0 0.1 10`、ランタイムで未対応の `execute on attacker`、マクロ行 `$setblock 5 -60 $(z) minecraft:gold_block` を呼ぶ行がある
- x=6：3 個のチェーンの 2 個目が上と同じ `particle`
- 変換器は 2 本ともランタイムに振り分けた（`chainRoute: runtime`）。x=2 はマクロのため `deferred` になった
- Java と BE で、スコア `cb` の 6 件（関数の `particle` と `execute on` の後の行、マクロ関数の後の行、チェーンの後続ブロック）とブロック (5,-60,5) の `minecraft:gold_block` が一致した
- コミット `20a258d`（main）の変換器とホストでは、2 本とも `unsupported`（`ランタイム実行・BE への委譲ともに未対応: particle`）になり、`chainRoute` の照合で失敗した
- `packages/runtime-host/src/host.ts` だけを main に戻すと、スコアは一致し、ブロック (5,-60,5) は `minecraft:air` になった。チェーンから呼んだ関数のマクロ行が委譲されなかった

### 配布マップでの振り分け

`sample-map/` の 19 本（ZIP 名の順）を、変換器と同じ `collectDatapacks` と `prepareWorldCommands` で振り分けた（作業用スクリプト、コミットしていない。Java 版別文法は `npm run setup:grammars` で生成したもの）。

| | BE コマンド | ランタイム | 未対応 |
| --- | ---: | ---: | ---: |
| main（`20a258d`） | 609 | 333 | 1,077 |
| #747 の変更後 | 591 | 533 | 895 |

- 変更後、失敗として扱うブロックがあるチェーンは 71 本（114 ブロック）。理由は `particle` 48、`summon` 27、`setblock` 16、エンティティ NBT 9、`bossbar` 5 など。マクロで `deferred` にしたチェーンは 2 本
- BE コマンドのチェーンの減少（18 本）は、新たに `deferred` になったチェーンと同じ状態を読み書きするため、#372 の規則で一緒に移したもの
- 残りの未対応の主なもの：ランタイムで未対応のディメンション 395 本、版別文法がない（DataVersion 3700）219 本、1 個だけのブロックの `particle` 56 本、起動できる先頭がない 44 本
