# 行商人に付く連れのラマ（#1305）

Java 26.3、BDS 1.26.70.3、安定版 `@minecraft/server` 2.11.0 で 2026-12-24 に測った。根拠は [`trader-llamas.servers.test.ts`](../../../packages/runtime-host/src/trader-llamas.servers.test.ts)（3 回続けて通過）。「手段の比較」の生成イベントとイベントの順は、実装の前に使い捨てのスクリプトで 1 回ずつ測った（テストには残していない）。

## Java

`summon wandering_trader` で置いた行商人にラマは付かない。ワールドを保存して変換した配置データには、行商人 1 体と、別に `summon` したラマ 1 頭だけが載る。

## BE

- `spawnEntity` でも `summon` コマンドでも、行商人が出た次の tick に `minecraft:trader_llama` が 2 頭生まれる。`entitySpawn` の `cause` は `Event` で、その時点で行商人に引き綱でつながっている
- ラマが生まれた tick では、`runInterval`・`waitTicks` の処理が `entitySpawn` より先に動き、ラマが見える

### 手段の比較

| 手段 | 結果 |
| --- | --- |
| 生成イベントの指定（`minecraft:entity_spawned`・`minecraft:entity_born`・`minecraft:ageable_grow_up`・`minecraft:start_despawn`・存在しない名前） | 効かない。`spawnEntity` と `summon` のどちらでも 2 頭生まれた |
| `entitySpawn` で `remove()` | 消える。リードは落ちない。ただし、同じ tick のランタイムのコマンドからは見える |
| ランタイムの tick より前に登録した `runInterval` で `remove()` | 消える。後に登録した `runInterval` から毎 tick 数えても、40 tick の間ずっと 0 頭 |

## 実装

再配置とランタイムの `summon` が出した行商人に動的プロパティの印を付け、印のある行商人に引き綱でつながって生まれたラマを、ランタイムの tick の前に消す（`trader-llamas.ts`）。間に合わなかった分は `entitySpawn` で消す。NBT のない `summon wandering_trader` は BE のコマンドに渡していたので、ランタイムに回す。

| 観測 | ラマ（Java から来た 1 頭を除く） |
| --- | --- |
| 保存済みの行商人 1 体を変換して開く | 0 頭 |
| ランタイムの `summon`（NBT なし・あり） | 0 頭。リードも落ちない |
| ワールドを開き直す（行商人 3 体） | 0 頭 |
| 印のない行商人（スクリプトで直接 `spawnEntity`） | 2 頭（BE の自然発生の行商人には手を入れない） |

Java のワールドに保存されていたラマは残る。
