# `setblock` で置いた押下済みボタンが動かす範囲（#1437）

Java 26.3、BDS 1.26.71.1。壁のボタンをインパルス N に付け、N の西・東・下・上にもインパルスを置いた。これらはボタン自身とは隣り合わない。押された状態のボタンを `setblock` で置いて 10 tick 進めた。

| 版 | 動いたインパルス |
| --- | --- |
| Java | N だけ |
| BDS | N と、N の西・東・下・上の全部 |

Java でも、試験プレイヤーがレバーを引くと、付いたブロックの隣のインパルスまで動く（[#722 の実測](722-impulse-order.md)）。`setblock` による押下の再現は、この範囲について Java の操作と一致しない。

根拠は `packages/bridge/src/impulse-order.servers.test.ts` の `powers the impulse blocks around the attached block …`。

## `convert/remembered-facing` のプレイテストへの影響

修正前（コミット `e98686f9` の親）のシナリオは、`x` が 1 ずつ違うインパルスを並べていた。各関数の先頭と、`x=3` の条件・`fill` のチェーンの末尾に連番の記録を足し、`setblock` のボタンで順に押した。

| 版 | 実行順 |
| --- | --- |
| Java | saved、rotate、clones、template、チェーン、after |
| BDS | チェーン、saved、clones、rotate、template、after |

- Java のスコアは正解データと一致した。BDS との差は #1437 の 11 件と同じだった。
- 修正前のシナリオの起動を、BDS で観測した順に並べ替えて Java で実行した（起動は `redstone_block`、10 tick おき）。正解データとの差は 11 件で、スコア名も値も BDS の結果と一致した。覚えた向きの判定は、実行された順のとおりに動いている。
- 計測は一時的なテストで1回ずつ行った。BDS の順は実行ごとに変わりうる（#722）。

シナリオは、インパルスの間を空けて直した（#1472）。
