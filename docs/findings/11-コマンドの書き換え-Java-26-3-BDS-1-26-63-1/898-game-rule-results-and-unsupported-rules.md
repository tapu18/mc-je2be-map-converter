### ゲームルールの結果の値と、対応のないルールの BE での動作（#898）

2026-12-14 に Java 1.20.4〜26.3 と BDS 1.26.70.3 で測った。

| 事実 | 根拠 |
| --- | --- |
| Java の `gamerule <名前>` と `gamerule <名前> <値>` の結果は値そのもの（真偽値は 1・0）。1.20.6・1.21.4・26.3 で同じだった | シナリオ `datapack/game-rule-results`（26.3）。旧版は使い捨ての測定で、テストには残していない |
| Java 26.3 では、すでに同じ値のルールを設定すると失敗し、結果・成否とも 0 になる（`Game rule … is already set to …`）。1.20.6・1.21.10・1.21.11・26.1・26.2 では成功する | 26.3 はシナリオ `datapack/game-rule-results` の `#set_false_again` と `convert/game-rule-chain` の `#again`。旧版は使い捨ての測定 |
| `playersNetherPortalCreativeDelay` の新規ワールドの既定値は 1.20.4〜1.21.1 が 1、1.21.2 以降が 0。対応表にあるほかの未対応ルールの既定値は、測った全版で一致した | 使い捨ての測定。全対応版で新規ワールドを作り、保存値を対応表と比べた |
| Java 26.3 の `spawner_blocks_work = false` でスポナーは湧かず、`true` に戻すと `spawn_mobs = false` でも湧く。Chunker の出力をそのまま BDS で開くと `doMobSpawning = false` でも湧く | `packages/bridge/src/unsupported-game-rules.servers.test.ts` の `stops the spawners …` |
| スポナーの `RequiredPlayerRange` を 0 にしてから Chunker に渡すと、BDS で 15 秒間湧かなかった。スポナーのブロックは残る | 同上 |
| BDS の `fill` は 32768 ブロックまで成功し、33792 ブロックは成功件数 0 だった | 同ファイルの `measures the BE behavior …` |
| BDS では 1 ブロックに詰めた牛 40 体が 10 秒後も減らなかった（Java の既定の上限は 24） | 同上 |
| BDS の `randomTickSpeed = 0` ではツタが 10 秒間広がらず、1000 にすると広がった | 同上 |

試練のスポナーは、`spawn_mobs = false` の Java と、変換後に `doMobSpawning = false` とした BDS の両方で 15 秒前後湧かなかった。ただし BDS で湧く条件を確かめた対照がないため、BE で止まる根拠としては弱い。
