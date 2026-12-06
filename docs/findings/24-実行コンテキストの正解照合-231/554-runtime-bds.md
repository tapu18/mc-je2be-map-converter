## 実行コンテキストの BDS ランタイム照合（#554）

`execute-context`・`execute-anchor`・`execute-dimension` を `bedrockRuntime: "actions"` で変換後のランタイムに通し、BDS 1.26.66.1 で Java 26.3 の正解データと比べた。3本とも必須観測（`requiredObservations`）が完全一致し、未対応として失敗した操作はなかった。3回続けて同じ結果だった（`JE2BE_SCENARIO_IDS='["datapack/execute-context","datapack/execute-anchor","datapack/execute-dimension"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts -t bedrock`、ベースは `bdf134b`）。

- [execute-context](../../../scenarios/datapack/execute-context.json)：`as @e[type=marker,…] at @s` の後の `^ ^ ^1`、`rotated 90 0`、`facing … anchored eyes` のローカル座標で置いたブロック（6..11, -60..-58, 7..11 の範囲）と、`execute in minecraft:the_nether`・`if entity`・`if/unless function`・`if data storage` の条件で書いた storage が一致した
- [execute-anchor](../../../scenarios/datapack/execute-anchor.json)：防具立ての `anchored feet` と `anchored eyes` から `^ ^ ^1` に置いたブロックの高さ（8,-60,9 と 8,-58,9）が一致した
- [execute-dimension](../../../scenarios/datapack/execute-dimension.json)：nether と overworld の同じ座標（8 80 8）に別のブロックを置き、それぞれの次元の `if block` で書いた storage の `nether`・`overworld` が両方 1 になった。次元を区別しなければ後の `setblock` が先のブロックを上書きし、`nether` が書かれない配置。BE の nether は `loadedDimensions: ["nether"]` で読み込んだ。Java の `execute in minecraft:the_nether run forceload add 8 8` も BE のランタイムで失敗しなかった
