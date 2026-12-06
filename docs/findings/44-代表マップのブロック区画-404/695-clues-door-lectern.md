## 区画1の clues：書見台の本の有無、扉の比較、起動順（#695）

対象: Java 26.3、BDS 1.26.66.1、Chunker 1.21.0、Geyser revision `e9271c00413bc75d0df5b3c4f1d9ca9c9764d4c7`。main `c55fd89` から作業した #695 のブランチ。

| 事実 | 根拠 |
| --- | --- |
| BE の書見台のブロック状態は `minecraft:cardinal_direction`・`powered_bit`・`direction` だけで、本の有無を持たない。Geyser 表の逆引きでは `has_book=true` と `false` が同じ BE の状態に当たる。本はブロックの `minecraft:inventory` のスロット0に入っている | 実機テストの BDS ログ（`blocks` 観測の応答 `"hasBook":true`）。`blockText` の本の内容の一致（#495） |
| ランタイムの `execute if block <書見台> lectern[has_book=true]` は、修正前は逆引きの候補が2つ残って曖昧になり、失敗していた。在庫のスロット0の有無で候補を絞ると、本のある書見台で条件が成り立ち、扉を開く `door` 関数が動いた | 一時的な診断ログ（後述の実行）で、部屋4・6が `hasBook=true` を読み、扉が `open_bit=true` になった。`packages/runtime-host/src/host.ts` の `readCandidates` |
| 立て看板の逆引きの候補は水没だけが違う。観測で `Block.isWaterlogged` を併せて取ると、Java と同じ `oak_sign[rotation=4,waterlogged=false]` に1つに決まる。書見台も本の有無を併せると1つに決まる | `packages/bridge/src/representative-map/blocks.servers.test.ts` の clues の看板と書見台の期待（3回成功） |
| 鉄扉の `half` が `different` になったのは、BE の扉が閉じていて、Java の状態（`open=true`）が逆引きの候補に入らないためだった。比較では、Java の状態が候補にないとき、その座標の必須の状態をすべて `different` にしていた。候補がそろって Java と同じ値を持つ状態（`half`）は一致とするように直した | 同テストの `comparison.diffs`（候補は `half` が一致し `open=false`）、`packages/bridge/src/scenario/compare.test.ts` |
| 各部屋のボタンは、下の `book`、上の看板、北の `clues`（続くチェーンが書見台を条件に扉を開く）の3つのインパルスを同じ tick に起動する。変換後は3つとも `deferred` のチェーンになり、その tick のコマンドブロックの後に、起動された順に動く。この順は実行ごとに変わった。ある1回では、部屋4・6だけが book → clues の順で扉が開いた。部屋1・2・3・5は clues が先に動き、書見台の位置がまだ空気で、扉は開かなかった | 一時的に `launcher.ts` の deferred 実行と `readCandidates` に診断ログを入れた実行（コミットしていない）。変換レポートの `commands.chains`（3つとも `deferred: true`） |
| 実機テストを5回実行して、clues の扉が開いた部屋は (3,4,6)・(1,4,5)・(3,4,6)・(4,6)・なしだった。扉が開いた部屋では、`bridge`・`passage` も Java と一致した。区画の `after-repeat-input` は、部屋6が開いた回だけ一致した | `blocks.servers.test.ts` の `BDS baseline blocks` のログ。Java の記録では6部屋とも扉が開く（`blocks.java.json`） |

Java の順を BE で再現する作業は #722 で扱う。
