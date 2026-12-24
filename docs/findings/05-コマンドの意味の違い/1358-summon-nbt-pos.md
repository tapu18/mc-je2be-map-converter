## `summon` の NBT に書いた `Pos`（#1358）

Java 26.3、BDS 1.26.70.3。[シナリオ `datapack/summon-pos`](../../../scenarios/datapack/summon-pos.json) と [Java の記録](../../../scenarios/datapack/summon-pos.java.json)。

- `summon <種類> <座標> {Pos:[…]}` の Java の結果は、コマンドの座標になる。marker、interaction、text_display、item_display、block_display、防具立てで同じだった。marker は整数のリストの `Pos` と、`execute positioned` の下の相対座標でも同じ。
- text_display の `text` のセレクタは、`Pos` の位置を基準に `distance` を測る。`Pos` がなければディメンションの原点（0, 0, 0）が基準になる。どちらの場合も、コマンドの座標は基準にならない。

BDS でも、変換したランタイムで同じ位置と文字になった。

再実行：

```sh
JE2BE_SCENARIO_IDS='["datapack/summon-pos"]' npm run test:servers -- packages/bridge/src/scenario/scenarios.servers.test.ts
```
