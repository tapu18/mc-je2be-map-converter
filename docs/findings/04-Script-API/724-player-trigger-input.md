# プレイヤーが入力する trigger の入口（#724）

BDS 1.26.66.1、`@minecraft/server` 固定版、Java 26.3 で測定した。

## カスタムコマンドの source（BDS）

ランタイムの `/je2be:trigger`（`CommandPermissionLevel.Any`）を、GameTest の試験プレイヤーとコンソールから呼んだ。根拠は `packages/runtime-host/src/trigger-input.servers.test.ts`（手元で3回連続で成功）。

| 呼び方 | `CustomCommandOrigin` | 結果 |
| --- | --- | --- |
| `SimulatedPlayer.chat("/je2be:trigger t set 3")` | コールバックが呼ばれない | スコアは変わらない。GameTest のチャットはコマンドとして解釈されない |
| `Player.runCommand("je2be:trigger t set 5")` | `sourceType` Entity、`sourceEntity` はそのプレイヤー | 成功（`successCount` 1） |
| コンソールの `execute as <player> run je2be:trigger u` | `sourceType` Entity、`sourceEntity` はそのプレイヤー | 成功 |
| コンソールの `je2be:trigger t set 4` | `sourceType` Server、`sourceEntity` なし | 入口がプレイヤー以外として失敗させる（`successCount` 0） |

- `sourceType` と `sourceEntity` は、開発中にコールバックへ一時的に入れたログで確かめた。テストには、各呼び方の成否とスコアを残した。
- `Player.runCommand` は、プレイヤーの `commandPermissionLevel` を Any（0）にしても `scoreboard players set @s d 9` が成功した（同じテスト）。プレイヤーの権限レベルを見ないため、この方法では `/je2be:trigger` を権限 Any で登録したことの効果を確かめられない。実クライアントでのチャット入力と権限は #421 で確かめる。

## Java との照合

`scenarios/convert/trigger-input` で、Java の `execute as Probe at @s run trigger …` と、変換後の BE で試験プレイヤーが入力した `/je2be:trigger …` の成否とスコアを比べた。必須の観測5項目（`scores.a`〜`scores.d`、`inputs`）がすべて一致した（`scenarios/convert/trigger-input.java.json`）。

| 入力 | Java の成否 | 理由 |
| --- | --- | --- |
| `trigger a set 5` | 成功 | 有効化済み |
| `trigger a add 2` | 失敗 | 直前の成功で消費済み |
| `trigger b set 7` | 失敗 | スコアはあるが有効化していない |
| `trigger c`、`trigger c` | 成功、失敗 | 引数なしは 1 を足す。2回目は消費済み |
| `trigger d set 4` | 失敗 | `dummy` の目的変数 |
| `trigger missing` | 失敗 | 目的変数がない |
| `trigger a add -3`、`trigger a set 9` | 成功、失敗 | 変換したコマンドブロックの `scoreboard players enable @a a` で再有効化した後。2回目は消費済み |

## 代表マップ

区画5 `players` の各室の `trigger repr_ready set 1` と、区画7 `click-ui` のチャット経路 `trigger repr_choice set 1` を、試験プレイヤーの `Player.runCommand` で `/je2be:trigger` として実行した。区画5は32点すべて、区画7は `chat`・`chat-repeat`・`direct`・`direct-repeat` が新たに Java と一致した（`players.servers.test.ts`、`click-ui.servers.test.ts`）。区画7の残り（`sign` 以降）は看板のクリック（#589）が未実行のため一致しない。
