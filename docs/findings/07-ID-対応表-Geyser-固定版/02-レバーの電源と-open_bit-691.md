## レバーの電源と `open_bit`（#691）

対象: BDS 1.26.66.1、Geyser revision `e9271c00413bc75d0df5b3c4f1d9ca9c9764d4c7`、Java 26.3。

| 事実 | 根拠 |
| --- | --- |
| BE のレバーは `lever_direction` の8値（`up_north_south`・`up_east_west`・`down_north_south`・`down_east_west`・`north`・`south`・`east`・`west`）のどれでも、`open_bit=true` のときだけ隣の `redstone_lamp` が `lit_redstone_lamp` になる | `packages/bridge/src/lever-power.servers.test.ts`（2026-12-06、3回連続成功） |
| 固定版の Geyser 表は、床・天井の東向き・南向き（Java `face=floor\|ceiling`、`facing=east\|south`）の8行で `open_bit` を Java の `powered` と反転させる。BE の状態1つに、電源の違う Java の状態が2つ当たる | `servers/mappings/mappings.json` の行、同テストの前提の検査 |
| この反転のため、ランタイムは `execute if block <pos> minecraft:lever[powered=true]` を BE の状態から一意に決められず、曖昧として失敗した。代表マップ区画1の繰り返しブロック（扉・門・2本のレバー・赤テラコッタの条件）が `bridge` を呼ばず、扉を手で開けても橋が置かれなかった | #691 の調査（修正前の main `d2cc6c9` で変換した区画1を BDS で操作） |
| レバーの条件と読み取りに使う行だけ `open_bit` を `powered` に合わせると（`leverPredicateRows`）、条件は BE の `execute if block … lever ["open_bit"=true]` に変換される。扉を手で開けた区画1の1室目で、橋の6ブロック・引っ込み・再展開・通路の開通と模様の複製が Java の記録と同じになった | 同上（修正後に変換した区画1）、`packages/converter/src/chunker-block-mappings.test.ts` |
| 同じ修正で区画3（circuits）の門が開き、`exit` が3回の実機テストで一致した | `packages/bridge/src/representative-map/circuits.servers.test.ts`（3回、`BDS baseline circuits: 新しく一致 ["exit"]` を含む） |

配置（`setblock` の書き込み）は Geyser の行のままにしている。
レバーの配置側（`setblock`・地形変換）で電源が反転する可能性は #710 に記録した（推定）。
