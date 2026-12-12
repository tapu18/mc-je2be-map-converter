# load・tick・schedule の関数の実行元（#800）

Java 26.3 と BDS 1.26.66.1 で、`scenarios/datapack/function-source` を照合した（`packages/bridge/src/scenario/scenarios.servers.test.ts`、`JE2BE_SCENARIO_IDS='["datapack/function-source"]'`）。3回続けて既知差分なしで一致した。

## Java の実行元

`minecraft:load`・`minecraft:tick`・`schedule` の関数と、RCON から修飾なしで呼んだ関数は、どれも同じ位置と向きで動く。

- **位置**：その時点のワールドの初期地点。ブロックの座標そのもので、中心（+0.5）ではない。`setworldspawn 20 -50 30 90 20` なら `[20, -50, 30]`
- **向き**：常に 0 0。初期地点の向き（上の例の 90 20）は使わない
- **変わる時点**：`setworldspawn` の後に始まる呼び出しから変わる。同じ呼び出しの続きの行と、そこから呼ぶ関数は、元の位置のまま

初期地点を別ディメンションに置いたとき（`execute in minecraft:the_nether run setworldspawn 10 70 12 45 10`）は、load・tick・schedule の関数がネザーで動いた。RCON から呼んだ関数は位置だけが変わり、オーバーワールドのまま。これは一度きりの調査用の実行で確かめ、シナリオにはしていない（#938）。

## BE の初期地点

変換後のワールドを BDS で開き、`world.getDefaultSpawnLocation()` を読んだ（調査用の実行）。

| Java の初期地点 | BE の `getDefaultSpawnLocation()` |
| --- | --- |
| 既定（超平坦、`0 -60 0`） | `0 -60 0` |
| `20 -50 30`（向き 90 20） | `20 -50 30` |
| `21 200 -3` | `21 200 -3` |
| ネザーの `10 70 12` | `10 70 12`（ディメンションはない） |

BE の `setworldspawn` でも値は変わる（`5 -40 6` → `[5, -40, 6]`）。そのためランタイムは変換時の値を持たず、呼び出しを始めるたびに `getDefaultSpawnLocation()` を読む。`execute in nether run setworldspawn …` は BE では失敗し、初期地点は変わらない。
