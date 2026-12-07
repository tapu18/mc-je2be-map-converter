## M2 のデータパックシナリオの BDS ランタイム照合（#555）

`execute-order`・`score-selector-conditions`・`storage-paths`・`macro-arguments` を `bedrockRuntime: "actions"` で変換後のランタイムに通し、BDS 1.26.66.1 で Java 26.3 の正解データと比べた。4本とも3回続けて同じ結果で、未対応として失敗した操作はなかった（`JE2BE_SCENARIO_IDS='["datapack/execute-order","datapack/score-selector-conditions","datapack/storage-paths","datapack/macro-arguments"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts -t bedrock`、ベースは `4dbb5ba` に #555 の修正を加えたもの）。

- [storage-paths](../../../scenarios/datapack/storage-paths.json)：`prepend`・`insert`・`list[{id:1}]` のフィルター・`list[-1]`・`data get … 0.5` の scale・`if data`・フィルター付きの `data remove` の結果が完全一致した
- [macro-arguments](../../../scenarios/datapack/macro-arguments.json)：修正前は `function … with block 9 -60 8` が引数を読めず `block_x` が書かれなかった（BE=なし、Java=9）。中核の `with block` が `readBlock().nbt` だけを読み、BDS ホストはブロックエンティティのデータを `readBlockNbt` でしか出さないため。`readBlockNbt` を先に読むように直した後は、直接指定・storage・marker の `data`・チェストの座標・欠落キーの失敗が完全一致した
- [execute-order](../../../scenarios/datapack/execute-order.json)：sort なしの `@e` の列挙順が BE で `[2,3,1]`、Java で `[1,2,3]`（召喚順）。`execute-order-reload` と同じ差（#736）
- [score-selector-conditions](../../../scenarios/datapack/score-selector-conditions.json)：`team=red` が BE で 0 体（Java は 1 体）、`team=!red` が 4 体（Java は 3 体）。ほかの `scores=` の範囲・未設定・複数目的、`unless score/entity`、`remove` の桁あふれ、`@a` と `gamemode` の空集合は一致した。チームの所属が BE に移らず、BDS ホストがエンティティの `team` を返さないため（#758）
