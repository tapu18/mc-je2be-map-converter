# return のない関数の結果（#468）

Java 26.3 と BDS 1.26.66.1 で、`return` を通らずに終わった関数・関数タグを呼んだときの結果を照合した。store 先は事前に -1 を入れ、書かれたかどうかを区別した。

- `execute store result|success … run function <id>` は、関数に `return` がなければ store を書かない（-1 のまま）。関数の中で `return` のない別の関数を呼んで終わる場合も同じ。storage への `store result` も書かない
- 2 個の関数のタグ（`t:none`・`t:none2`、どちらも `return` なし）も store を書かない
- 2 個の関数のタグで、片方が `return 5` なら `store result` は 5・`store success` は 1。片方が `return fail` でも `store result` は 0・`store success` は 1（成功として書く）
- 1 個の関数（`return fail`）だけのタグは `store result`・`store success` とも 0（関数単体の `return fail` と同じ）
- `return run function <return のない関数>` は呼び出し元を終え、呼び出し元の store は `store result`・`store success` とも 0 になる。`return run` の後の行は動かない
- `execute if function <return のない関数>` は不成立
- コマンドブロックから `function <return のない関数>`・`function #<return のない関数だけのタグ>`・`function <return fail の関数>` を呼ぶと、後ろの条件付きブロックは動かない。`return 1` の関数、`return 1` の関数を含むタグでは動く
- `schedule function` の予約先が `return` なしでも実行される

ランタイムは #468 まで、`return` のない関数を成功（結果は実行した行数）として扱い、store を書き、条件付きブロックを動かしていた。`return` のない関数は「結果なし」を返し、store を書かず、コマンドブロックには失敗として伝えるように直した。BDS の変換済みランタイム（`bedrockRuntime: "actions"` と、コマンドブロックの変換 `play`）でも一致した。

根拠は [シナリオ](../../../scenarios/datapack/function-no-return.json) と [Java の正解データ](../../../scenarios/datapack/function-no-return.java.json)、[コマンドブロックのシナリオ](../../../scenarios/convert/function-no-return-chain.json) と [Java の正解データ](../../../scenarios/convert/function-no-return-chain.java.json)。実サーバーの照合は `packages/bridge/src/scenario/scenarios.servers.test.ts`（`datapack/function-no-return`、`convert/function-no-return-chain`、`convert/gimmick-vault` の `#ackChain`）。Node の照合は `packages/bridge/src/runtime-context-ir.data.test.ts`（`function-no-return` の各操作の結果）。
