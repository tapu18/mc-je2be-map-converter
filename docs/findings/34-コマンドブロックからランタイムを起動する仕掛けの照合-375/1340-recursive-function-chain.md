## 奥に再帰する関数があるコマンドブロックのチェーン（#1340）

Java 26.3 と BDS 1.26.70.3 で、シナリオ [recursive-function-chain](../../../scenarios/convert/recursive-function-chain.json) を記録し、変換して照合した（`packages/bridge/src/scenario/scenarios.servers.test.ts`、BDS は 3 回連続で一致。記録は `scenarios/convert/recursive-function-chain.java.json`）。

- リピートのコマンドブロック → 関数 → 座標を x 方向に 1 ずつずらしながら、次が空気なら自分を呼ぶ関数。5 回呼ばれて壁の手前で止まる
- 自分を呼ぶ行の後の `execute if block` は、内側の呼び出しが `fill` で置いたブロックを読む。Java でも BE でも、一番奥を除く 4 回で成立した
- `return run function` で自分を呼び、計 4 回動く関数の成否を、後ろの条件付きブロックが使う。`return 1` で終わる関数の後ろは動き、`return fail` で終わる関数の後ろは動かない
- 同じ形で再帰する関数の結果を `execute store result score` に入れると、一番奥の `return run scoreboard players get` の値（4）になる
- 変換器は 4 本ともランタイムに振り分けた（`chainRoute: runtime`）
