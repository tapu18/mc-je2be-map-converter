# 命令が達成した進捗の報酬を次の行の前に実行する（#1239）

Java 26.3（オフラインの実クライアント接続、Carpet なし）と BDS 1.26.70.3（GameTest のプレイヤー）で確かめた。根拠は [実行順の比較テスト](../../../packages/runtime-host/src/event-order.servers.test.ts)（[Java の記録](../../../packages/runtime-host/src/event-order.java.json)）と [二重達成と費用のテスト](../../../packages/runtime-host/src/command-events.servers.test.ts)。直す前の BDS の順は [#1134 の実測](1134-event-order.md)。

## 結果

- #1134 で差が残った11試行（`give`・`replace`・`nested`・`twice`・`pulse`・`hurt`・`slay`・`kill`・`give_schedule`・`give_block`・`sign_give`）は、BDS でも Java と同じ順になった。比較テストは、全試行の一致を求める。
- 次の試行を足し、Java の順を記録した。BDS も一致する。

| 試行 | Java 26.3 |
| --- | --- |
| `loot replace entity` | before → **報酬** → after → sched |
| `damage`（攻撃者なし）で被弾の進捗 | before → **報酬** → after → sched |
| `give @a emerald 130`（3枠に入る） | before → **報酬**（1回）→ after → sched |
| `loot give` | before → after → sched → **報酬** → tick |
| プレイヤーを攻撃者とする `damage` の後に、落ちているアイテムを `kill` | 報酬は動かない（対象がアイテムの `player_killed_entity`） |

- `loot give` だけは、Java でも報酬が次の行の前に動かない。このため `loot give` は命令の直後に評価せず、`afterEvents` に任せる。
- 落ちているアイテムの `kill` は撃破の進捗を達成しない。このため変換器は、`type=item` だけを選ぶ `kill` を、報酬のためにチェーンを後へ回す理由にしない。

## BDS の通知

- `give`・`clear`・`kill`（BE への委譲）、Script API の在庫への書き込み、`applyDamage` のどれも、呼び出しの直後に在庫と体力を読めば結果がわかった。
- 命令が変えた在庫・ダメージ・撃破の `afterEvents` は、同じ tick に届いた。評価済みの変化を tick 単位で記録して突き合わせると、報酬が進捗を取り消す場合でも達成は1回だった。
- 同じコールバックの中で、命令の前後にスクリプトが別の枠を変えた場合と、別の牛を攻撃した場合は、命令の分がその場で1回、残りが `afterEvents` で1回ずつ達成した。

## 在庫の差分を取る費用

`give @a stick` と `clear @a stick` を40回続けて実行した時間の、1命令あたりの値。15回の中央値を3回の実行で取り、最小と最大を示す。プレイヤーは1人。

| 在庫 | `inventory_changed` の進捗あり | なし |
| --- | --- | --- |
| 空 | 0.53〜0.58 ms | 0.30〜0.35 ms |
| 30枠が埋まっている | 0.80〜1.23 ms | 0.33〜0.40 ms |

差は1命令・1人あたり、在庫が空で約0.2 ms、30枠で約0.4〜0.9 ms。進捗がなければ前後の在庫を読まない。

## 確かめていないこと

- `enchant` の後の報酬の時点は Java で測っていない。これまでどおり `afterEvents` で評価する。
- 落ちているアイテムの試行では、`damage` が当たったことは記録していない。
- `loot give` の直後に、同じプレイヤーへ `give` などを続けた場合の順は比べていない。
- ランタイムを通らない、BE のコマンドのまま残るコマンドブロックの `give` などは、これまでどおり `afterEvents` で評価する。

## 再実行

```sh
npm run test:servers -- packages/runtime-host/src/event-order.servers.test.ts packages/runtime-host/src/command-events.servers.test.ts
```
