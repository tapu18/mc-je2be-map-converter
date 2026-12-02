### worldborder の時間指定（#199）

`packages/bridge/src/worldborder-normalize.servers.test.ts` で Java 1.21.10 の `7` と 1.21.11 の `7s` を比較した。固定した境界から `add`、`set`、`warning time` を個別に実行すると、応答に示される時間はどちらも 7 秒だった（3回実行）。進行中の境界の操作全般は未検証。

#302 で同テストに極端な `warning time` を追加した。Java 1.21.10 の `2147483647` では応答に 2147483647 秒、1.21.11 の `2147483647s` では 107374182.35 秒が表示された。
