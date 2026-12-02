## execute の追加修飾句（#134）

Java 26.3 の [execute-extra](../../../scenarios/datapack/execute-extra.json) で観測した（[正解データ](../../../scenarios/datapack/execute-extra.java.json)）。負座標の `align xyz` は [-2, -60, 8]、`align xz` は [-2, -59.3, 8] になった。防具立てへの `facing entity` は feet と eyes で pitch が異なり、`rotated as` は対象の [90, 30]、`positioned as` は対象の位置を得た。

石・水・葉を積んだ列で `positioned over` の高さは world_surface と motion_blocking が 73、motion_blocking_no_leaves が 72、ocean_floor が 73 だった。この配置に限る観測である。`if blocks` は一致した2ブロックで all・masked とも結果 2、空気を含む範囲では masked が対応先の非空気を無視した。不一致、読み込み外チャンク、ディメンションの条件も同シナリオに記録した。

#233 の Java 26.3 RCON 確認では、空気同士の1ブロックを比較した `execute if blocks 16 70 16 16 70 16 17 70 16 masked` は成功して結果 0 を返し、`store success` で 1 を記録した。`unless blocks` は失敗し、`store result` の後にこの条件と `run` を続けると後続コマンドは実行されずスコアも作られなかった。`if loaded` は同じチャンクの Y=500 と Y=-100 の両方で成功した。未ロードの座標を使った `positioned over` と `unless blocks` は `That position is not loaded` を返し、終端の `if blocks` が同じエラーを返したときは `store result` で 0 が記録された。

終端の `if blocks` を marker 2 体で分岐させ、手前の marker の上だけに比較先と同じブロックを置いた。同じ保持者への `store result score` は `sort=nearest` で最終値 0、`sort=furthest` で最終値 1 になった。Node の照合と回帰確認は [runtime-context-ir.data.test.ts](../../../packages/bridge/src/runtime-context-ir.data.test.ts) にある。
