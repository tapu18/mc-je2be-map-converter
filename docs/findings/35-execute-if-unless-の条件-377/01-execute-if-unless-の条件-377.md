## execute if/unless の条件（#377）

Java 26.3 と BDS 1.26.66.1 で、`execute if|unless` の条件を静的な書き換え（コマンドブロックを BE の `execute` に書き換え、BE コマンドのまま残す）とランタイムの両方で照合した。各シナリオは3回連続で同じ結果（`packages/bridge/src/scenario/scenarios.servers.test.ts`）。

- BE の `execute` にある条件は `score`（`matches` と 5 つの比較）・`block`・`blocks`・`entity` だけ。`biome`・`loaded`・`dimension`・`function`・`data`（storage・entity・block）・`predicate`・`items`・`slots`・`stopwatch` は構文エラーになる（[results.json](../../../poc/execute-conditions/results.json)、`poc/execute-conditions/execute-conditions.servers.test.ts`）
- 静的な書き換え：[convert/execute-conditions](../../../scenarios/convert/execute-conditions.json) の 2 本のチェーン（54 個）は、変換器がすべて BE コマンドのまま残し（`chainRoute: "native"` で確かめる）、Java と完全に一致した。対象は 5 つの比較の `if`・`unless` を 3 対 5・3 対 3・5 対 3 と未設定の右辺で、`block` の一致・不一致・空気、`blocks` の `all`・`masked` を同じ領域・元が空気の所だけ違う領域・違う領域で、`entity` の有無で比べた。未設定の右辺との比較は Java・BE とも `if` が不成立、`unless` が成立した
- ランタイム：[datapack/execute-conditions](../../../scenarios/datapack/execute-conditions.json) の関数を、フェイクホスト（`packages/bridge/src/runtime-context-ir.data.test.ts`）と BDS の変換済みランタイム（`bedrockRuntime: "actions"`）で Java と比べた。スコアの比較（未設定の左辺を含む）、`data storage`（あるキー・ないキー・リストの範囲内と範囲外の添字・ない storage）、`function`（`return 1`・`return 0`）、`dimension`（`execute in the_nether` を含む）は両方で一致した
- Java は読み込まれていない位置（1000000 0 1000000）の `execute if block` と `execute unless block` を両方とも失敗させる。中核はそれまで、読めないブロックを不一致として扱い、`unless block` を成立させていた（#377 で Java と同じく両方失敗に直した）
- BDS のランタイムでは、関数の `block`・`blocks` が `if`・`unless` とも失敗し、`loaded` は未対応で関数が止まる。BE ホストの `readBlock` が常に未読み込みを返し、`isLoaded` がないため（#470）。フェイクホストでは Java と一致した
- `Dimension.getBiome` は既定のワールドの 3 か所で `minecraft:plains` を返した（`poc/execute-conditions/results.json`）
