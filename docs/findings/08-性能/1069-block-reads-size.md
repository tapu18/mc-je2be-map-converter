# #1069 生成パックの逆引き表（`blockStates`）の大きさ

計測日は2026-12-22。固定の Geyser 表（`servers/mappings/mappings.json`、BE 1,295 ID・35,723 行）と、#901 の実配布マップ 2 本（`map-01`・`map-03`、`sample-map/map-names.md`）を、ブランチ `1069-agent-96af8220` の `npm run convert:world` で変換した `behavior_packs/je2be_init/scripts/data.js` の大きさ。大きさは `export const <名前> = ...;` の 1 行の文字数（ASCII のためバイト数と同じ）。

## 変更

- 逆引き表を、値（状態名・状態値・Java ID）のプール、状態の組の一覧、BE ID ごとの行の文字列（36 進の索引）で書く（`packages/core/src/mappings/block-reads.ts`）。ランタイムは読んだ BE ID の行だけを展開する（`packages/runtime-host/src/execution-host.ts` の `rowsFor`）。
- 変換時に、ランタイムが逆引きし得る Java ブロックを IR・述語から集め（`packages/converter/src/block-reads.ts`）、その Java ブロックが写る BE ID の全行だけを書く。`if|unless blocks`・ブロックタグの条件などがあれば全表を書き、何も読まなければ書かない。

## 結果

| 対象 | 変更前 | 変更後 |
| --- | ---: | ---: |
| 全表（`blockStates` 行） | 7,341,924 | 676,190（約 9%） |
| `map-01` の `data.js`（`if blocks` 4 行があり全表） | 約 7.81 MB（#1069 本文） | 1,219,879 |
| `map-03` の `data.js`（逆引きは一部の Java ブロックのみ） | 約 7.88 MB（#1069 本文） | 687,625（`blockStates` 5,487） |

- 全表の大きさと、全 BE ID の行が変更前と同じに戻ることは `packages/bridge/src/block-reads.data.test.ts` の「writes the full table at less than half its object form」で確かめている。変更前の値は、同じ表を `initPackDataModule` で従来の形のまま書いたときの大きさ。
- 部分表で `execute if|unless block` の結果（一致・不一致・`ambiguous Java block state`）が全表と同じになることは、同ファイルの「answers the conditions as the full table does」で、表の全 BE ID・全行の状態を観測値として確かめている。条件は `air`・`cave_air`・階段の `waterlogged`・書見台の `has_book`。ホストが `isWaterlogged` と書見台の本で候補を絞る段は模していない。

