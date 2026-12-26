# チェーンから呼ぶ関数の、`store` を持つマクロの行（#1638）

コマンドブロック → 関数 → `$execute store … run …` の結果を、Java 1.20.5・26.3 と BDS 1.26.71.1 で比べた。

根拠は `scenarios/convert/macro-store-chain.json`（Java 26.3 と 1.20.5 の記録）と `scenarios/convert/macro-store-reward.json`（`advancement grant` の報酬を通した呼び出し。Java 26.3 の記録）。後者の 1.20.5 は、Fabric Loader 0.20.1 と Carpet 1.4.140+v240423 の一時的なサーバーで1回流し、26.3 の記録と全項目が一致した（シナリオの基盤は旧版の偽プレイヤーを扱わないため、記録のファイルはない）。

| `store` の行き先 | 終端 | 比べたもの |
| --- | --- | --- |
| スコア | `data modify storage`・`setblock` | 成否（成功と失敗）、結果 |
| storage | 同上 | 成否（成功と失敗）、結果 |
| エンティティ（marker の `data`） | 同上 | 成否（成功と失敗） |
| ブロック（チェストの `Items[n].count`） | 同上 | 成否、結果（ランタイムの終端だけ） |
| ボスバーの `value` | 同上 | 成否 |

- 上の成否は、終端がランタイムでも BE への委譲でも、どの行き先でも Java と一致した。
- 委譲した命令の結果の値は、`setblock`・`say`・1体を対象にした `tag`・`title @s`・`tellraw @s`・`spawnpoint @s` が Java も 1 で、BE の成功の数と一致した。`fill`（既定のモード）はランタイムが数えて一致した。
- `fill … hollow` は Java が変えたブロックの数（4）を返す。BE からは得られないため、この行だけを失敗させる。スコアは 0 になり、同じ関数の後ろの行は動いた。
- `return` のない関数は、中のマクロの行が成功しても、後ろの条件付きブロックを動かさなかった。`return 4` で終わる関数は、マクロの行を含んでいても、条件付きブロックと `execute store result` の両方が Java と一致した。
