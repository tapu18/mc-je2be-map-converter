# experience / xp（#550）

Java 26.3（固定 Fabric + Carpet の偽プレイヤー）と BDS 1.26.70.3（`@minecraft/server` 2.11.0、GameTest の試験プレイヤー）で照合した。Java の値はシナリオ [`convert/player-experience`](../../../scenarios/convert/player-experience.json)・[`datapack/experience`](../../../scenarios/datapack/experience.json) の `.java.json`、BE の API の値は [`poc/experience`](../../../poc/experience)（`results.json`、`experience.servers.test.ts`）。実装は `packages/core/src/features/player/experience.ts` と `packages/runtime-host/src/experience.ts`。

## Java の値

Java はレベルと、次のレベルまでの進捗を float で持つ。`experience query … points` は進捗とレベルに必要な数の積を切り捨てる。次の値は、Java の `giveExperiencePoints`・`setExperiencePoints` を float32 で計算した値と全部一致した（`experience.test.ts` の最初のテスト）。

| 操作 | Java の結果（レベル・レベル内のポイント） |
| --- | --- |
| `set 5 levels` → `add 6 points` → `set 2 levels` | 2・3。レベルを変えても進捗（6/17）を保ち、11 × 6/17 = 3.88 を切り捨てる |
| `add 3 levels` → `add 4 points` → `set 0 levels` | 0・2 |
| `add 3 levels` → `add 2 points` → `add -20 points` | 1・1。負の points はレベルを下げる。整数で数えると 2 だが float の誤差で 1 |
| `add 1 levels` → `add -100 points` | 0・0。0 で止まる |
| `add 2 levels` → `add 5 points` → `add -3 points` | 2・2 |
| `set 6 points`（レベル 0、必要 7） | 0・6 |
| `set 7 points`（レベル 0） | 失敗（`store success` 0）。状態は変わらない |
| `add 3 levels` → `add 4 points` → `set 0 points` | 3・0 |
| `add 20 levels` → `add 3 points` → `set 2 levels` → `set 20 levels` | 20・3 |
| `set 30000 levels` | 30000・0、結果 1 |
| `add 30 levels` → `add 50 points` → `add -200 points` | 28・59 |

結果値：

| 形 | 結果 |
| --- | --- |
| `add` | 対象の数。負の points で 0 に止まっても成功 |
| `set`（2 人のうち、1 人だけ必要な数を下回る `10 points`） | 1（成功した数） |
| `set` で全員が必要な数以上 | 失敗 |
| `set @a[tag=multi] 3 levels`（2 人） | 2 |
| `query … levels`・`query … points` | その値（7・10） |
| 対象なし（`set`・`query`） | 失敗 |

## BE の API

| 操作 | 結果 |
| --- | --- |
| `addLevels(n)` | レベル内のポイントを割合で保つ。5・6 から -3 で 2・4、+10 で 15・13（四捨五入。Java は切り捨てなので 2・3 になる） |
| `addExperience(-n)` | レベルを下げない。1・2 に -3 で 1・0、2・2 に -30 で 2・0 |
| `resetLevel()` | 0・0 |
| `resetLevel()` → `addLevels(L)` → `addExperience(p)`（p は L に必要な数未満） | L・p のまま。5・16、30・111、100・500、24791・0 で確認。2 tick 後も同じ |
| `addLevels(1000000)` など | 24791 で止まる。レベルの上限は 24791 |
| 範囲 [-16777216, 16777216] の外 | `ArgumentOutOfBoundsError` |
| コマンド `xp -3L`・`xp 5L` | `addLevels` と同じく割合を四捨五入で保つ。`xp -3L` は 0 で止まる |

`addLevels`・`addExperience`・`resetLevel` は型定義上 restricted-execution では呼べない（`index.d.ts` の `@privilege no-restricted-execution`）。

## ランタイムの扱い

- 中核が Java のレベルと float の進捗を計算し、ホストが `resetLevel` → `addLevels` → `addExperience` でレベルとレベル内のポイント（Java の照会値）を書く。読むときは BE の整数のポイントから、Java の照会で同じ値になる最小の float の進捗を作る。計算した進捗は、BE の値が書いたときのままである間だけ覚えておく（保存しない）
- 24791 を超えるレベルは BE で持てないため、書かずに `unsupported experience` で失敗させる（`datapack/experience` の `knownDiffs`）
- コマンドブロックのチェーンでは書き込める段階で実行する（`chain-assessment.ts` の `deferForNbt`）。全部のブロックを BE で実行できるチェーンの `experience add` はこれまでどおり BE の `xp` に書き換えるので、レベルの増減でレベル内のポイントが四捨五入になる

照合：`convert/player-experience` は 21 項目が完全一致。`datapack/experience` は 30000 レベルの 2 項目を除いて一致。
