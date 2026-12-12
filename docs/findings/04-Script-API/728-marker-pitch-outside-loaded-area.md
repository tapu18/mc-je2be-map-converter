# 読み込み範囲の外に置いた marker の pitch（#728）

Java 26.3、BDS 1.26.66.1。ブリッジの ticking area は x・z とも 0〜63。

## 実測

`scenarios/datapack/entity-nbt-read` の保存済み marker（`Rotation:[33.3f,12.7f]`）を、`setup` の z だけ変えて変換し、BDS の `bedrockRuntime: "actions"` で読んだ（それぞれ3回起動し、3回とも同じ値）。

| marker の z | `data get … Rotation` | `Rotation[1] 10` のスコア | Java の正解 |
| --- | --- | --- | --- |
| -0.5（範囲に隣接するチャンク z=-1） | `[33.30000305175781, 12.699996948242188]` | 126 | `[33.29999923706055, 12.699999809265137]`・126 |
| 6.5（範囲内） | `[33.30000305175781, 0]` | 0 | 同上 |

- 範囲内では、BDS が pitch を毎 tick 10° ずつ 0° へ戻す既知の挙動（[#427](../05-コマンドの意味の違い/427-entity-pitch.md)）と合う値になった。範囲外では初期化で書いた pitch がそのまま読めた。
- `Pos`・`Motion`・`UUID` と yaw は、どちらの位置でも同じ値だった。範囲外の読み取りは3回の範囲では揺れなかった。
- 変更前のシナリオは、marker を範囲外に置いたために、この差を一致として扱っていた。範囲内へ移し、`knownDiffs` に受け持ちの #603 を書いた。Java の正解データは記録し直しても変わらなかった。

## 再現

`entity-nbt-read` の `knownDiffs` から `marker` と `list` のキーを外し、marker の z を -0.5 と 6.5 にして、次で差分を見る。

```sh
JE2BE_SCENARIO_IDS='["datapack/entity-nbt-read"]' npx vitest run --config vitest.servers.config.ts --retry=0 packages/bridge/src/scenario/scenarios.servers.test.ts
```
