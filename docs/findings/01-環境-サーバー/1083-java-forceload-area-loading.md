# Java 起動直後の forceload 範囲の読み込み（#1083）

`JavaServer.start()` は既定で `forceload add 0 0 63 63`（4×4 チャンク）を実行し、以前は角のチャンク (0,0) の `execute if loaded` だけを待っていた。Java 26.3 を `taskset -c 0`（1 CPU）で起動し、戻った直後に各チャンクの原点で `execute if loaded <cx*16> 0 <cz*16>` を調べると、3 回の起動で読み込み済みは 16 チャンクのうち 1〜3 個だった（`L...............`、`L...L...........`、`L...L...L.......`。起動後 5〜33 ms の間に 3 回調べても変わらなかった）。制限なしの起動では 3 回とも 16 チャンクすべてが読み込み済みだった。

未読み込みのチャンク (0,1) の `2.3 -50 20.3` に `summon minecraft:armor_stand` を実行すると `Summoned new Armor Stand` が返った。召喚の応答だけでは、エンティティが読み込み済みのチャンクにいるかはわからない。

1 CPU では `poc/coordinates/coordinates.servers.test.ts` が [PR #1082 の CI](https://github.com/tapu18/mc-je2be-map-converter/actions/runs/49542628842/job/152535946198) と同じく、`tp/int: expected 'No entity was found' to match /Teleported/` で失敗した。z=20 の列はチャンク (0,1) にある。起動時に forceload 範囲のすべてのチャンクを待つようにした後（`waitForJavaChunks`、`packages/bridge/src/java.ts`）は、同じテストが 1 CPU で 3 回、制限なしで 3 回成功した。
