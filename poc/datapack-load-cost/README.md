# 変換したデータパック関数の起動時読み込み（#631）

配布マップ由来の文字列を使わない合成 JE データパックを製品の `collectDatapacks` で変換し、製品の `writeInitPack` で作った初期化パック（`scripts/datapacks.js` など）を BDS で起動する。モジュールのコンパイル、`datapacks.js` の評価、`loadDatapacks`、初回 tick までの時間と、BDS プロセスの RSS、watchdog などの警告を記録する。結果と解釈は `docs/findings/08-性能/631-datapack-load-cost.md`（`results-main.json`、`results-212mb.json`）と、関数の行を初回利用時に復元するようにした後の `docs/findings/08-性能/774-lazy-function-decode.md`（`results-lazy.json`、`results-lazy-212mb.json`）。

```sh
node tools/agent-runner/prepare.ts
# 規模（行数）ごとに独立した BDS プロセスで3回。results-<ラベル>.json に保存する
node poc/datapack-load-cost/record.ts main 0,1000,3000,10000,13000,20000,25000,30000 3
node poc/datapack-load-cost/record.ts 212mb 130000 1
# CI と同じ検証（1,000行を1回。初回 tick まで届き、エラーがないこと）
npx vitest run --config vitest.servers.config.ts poc/datapack-load-cost/load-cost.servers.test.ts
```

- 入口だけを `scripts/probe.js` に替え、`mark-start.js` → `datapacks.js` → `mark-datapacks.js` → `main.js` の順に import する。全モジュールのコンパイルは最初の評価より前に終わるため、`start` の印はコンパイル後の時刻になる。
- `nodeDecodeAllMs` は Node V8 で全行を復元する時間（#774 以降 `loadDatapacks` は復元しない。変換器の検証に相当）。
- `loadDatapacks` の時間は製品のログ `[je2be] datapacks loaded: N functions in X ms` を読む。
- 1関数は12行（13万行では変換器の10,000ファイル上限を避けるため15行）。実行するのは `minecraft:load`・`minecraft:tick` の1行関数だけ。
- 記録モード（`JE2BE_LOAD_COST_OUTPUT`）は失敗（watchdog による停止など）も結果として保存し、合否にしない。watchdog とメモリの設定は既定のまま。
