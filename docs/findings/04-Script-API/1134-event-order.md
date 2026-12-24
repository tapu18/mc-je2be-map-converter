# 進捗の報酬・看板クリックと通常 tick の実行順（#1134）

> 下の表の BDS の列は #1134 の時点の記録。命令が達成した進捗の差は #1239 で直し、全試行が Java と一致する（[#1239 の実測](1239-command-rewards.md)）。

Java 26.3（オフラインの実クライアント接続、Carpet なし）と BDS 1.26.70.3（GameTest のプレイヤー）で、同じデータパックの実行順を記録した。根拠は [比較テスト](../../../packages/runtime-host/src/event-order.servers.test.ts)、[シナリオ定義](../../../packages/bridge/src/scenario/runtime-host/event-order.ts)、[Java の記録](../../../packages/runtime-host/src/event-order.java.json)。記録を固定した後、比較テストを3回連続で実行し、3回とも同じ記録と一致した。

各段階は1つの storage のリストに名前を追記する。報酬関数はスコア・storage・タグも書き、後続行・`schedule`・次の tick 関数は、読めたものを追記する。`before`・`after` は呼び出し元の関数の最初と最後の行、`sched` は呼び出し元が入れた 1t 後の予約、`late` は報酬関数が入れた 1t 後の予約、`tick` は次の tick 関数。

| 試行 | Java 26.3 | BDS 1.26.70.3 |
| --- | --- | --- |
| イベントなし | before → after → sched → tick | 一致 |
| `tick` トリガー | tick → late → sched → 報酬 → tick | 一致 |
| 看板のクリック | before → after → tick → sched | 一致 |
| tick 関数の途中で `give`・`item replace`・`damage … by` | before → **報酬** → after → sched → late → tick | before → after → sched → **報酬** → tick → late |
| `give` の後に `clear` | 同上（報酬は1回） | 同上（報酬は1回） |
| `give` を2回（報酬が進捗を取り消す） | before → 報酬 → between → 報酬 → after | before → between → after → sched → 報酬 → 報酬 |
| 報酬関数の中の `give` が別の進捗を達成 | 外側の報酬の途中に内側の報酬が割り込む | 外側の報酬が終わってから内側の報酬 |
| プレイヤーの攻撃で弱らせた後に `kill` | before → 被弾の報酬 → between → 撃破の報酬 → after | before → between → after → sched → 被弾の報酬 → 撃破の報酬 |
| 一撃で倒す `damage … by` | before → 撃破の報酬 → 被弾の報酬 → after | before → after → sched → 撃破の報酬 → 被弾の報酬（下記の修正後） |
| 予約関数の途中で `give` | before → 報酬 → after → tick | before → after → 報酬 → tick |
| コマンドブロックから起動した関数の途中で `give` | before → 報酬 → after → tick → sched | before → after → tick → sched → 報酬 → tick |
| 看板のクリックで起動した関数の途中で `give` | before → 報酬 → after → tick → sched | before → after → 報酬 → tick → sched |

## わかったこと

- Java は、命令が進捗を達成すると、その行の直後、呼び出し元の次の行より前に報酬関数を実行する。次の行は報酬のスコア・storage・タグを読める。入れ子でも同じ。
- BDS では、`afterEvents` の通知を受けてから報酬関数を実行するため、tick 関数と予約関数の後、次の tick 関数の前になる。呼び出し元の後続行と、同じ tick の予約関数は報酬の書き込みを読めない。報酬関数が入れた 1t 後の予約は、Java より1 tick 遅れる。
- コマンドブロックから起動した関数では、報酬がさらに1 tick 遅れる。
- 遅れて動いた報酬でも、その次の tick 関数はスコア・storage・タグをすべて読めた。各試行の終わりに、BE のスコアボードの値（`#reward`・`#left`）はランタイムの値と一致した。報酬の書き込みの同期漏れは見つからなかった。

## 直したことと残した差

- BDS は一撃で倒した攻撃を `entityHurt`、`entityDie` の順に通知し、修正前は被弾の報酬が撃破の報酬より先に動いた（Java は逆）。`packages/runtime-host/src/advancement-triggers.ts` で、体力が 0 になった攻撃の被弾の評価を、同じ原因の `entityDie` の後に回した。攻撃で弱らせた後に `kill` で倒した場合は、Java と同じ「被弾 → 撃破」のまま。比較テストの `slay`・`kill` が両方の順を確かめる。
- 命令が達成した進捗の報酬を次の行の前に実行するには、中核の実行器とホストの契約の変更が要る。#1239 で扱う。当時は差が残る11試行を `event-order.bedrock.json` に固定した（#1239 で削除）。

## 確かめていないこと

- `using_item`・`location` は `tick` トリガーと同じ処理（`runAdvancementTick`）から評価するが、この比較には入れていない。
- 倒された側がプレイヤーのときの `entity_hurt_player` と `player_killed_entity` の順は比べていない。

## 再実行

```sh
npm run test:servers -- packages/runtime-host/src/event-order.servers.test.ts
```

記録を取り直すときだけ `JE2BE_RECORD=1` を付ける。
