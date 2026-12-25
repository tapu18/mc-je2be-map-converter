# 棒の使用・死亡・退出の判定基準を最初に読む関数（#1485）

Java 26.3、BDS 1.26.71.1。根拠は [`score-event-order.servers.test.ts`](../../../packages/runtime-host/src/score-event-order.servers.test.ts)。Java で保存したワールドを変換し、同じ操作の後に、加算後の値を最初に読んだのがどの関数かを比べた。Java は素の接続のプレイヤー、BDS は GameTest の擬似プレイヤー。

読む側は、常時実行のリピートのコマンドブロックが呼ぶ関数、`#minecraft:tick` の関数、毎 tick 予約し直す `schedule` の関数。命令で死亡させる試行では、命令の次の行でも読む。「修正前」は、`afterEvents` を受けた時点で加算していたときの値。

| 基準 | 操作 | Java | BDS（修正前） | BDS（修正後） |
| --- | --- | --- | --- | --- |
| `used:carrot_on_a_stick`、`used:warped_fungus_on_a_stick` | 空中で使う | tick 関数 | コマンドブロック | tick 関数 |
| `deathCount`、`custom:deaths` | tick の外からの死亡（Java は RCON の `kill`、BDS は `Player.kill()`） | tick 関数 | コマンドブロック | tick 関数 |
| 同上 | 衰弱の効果で死亡 | tick 関数 | コマンドブロック | tick 関数 |
| 同上 | tick 関数の `effect give … instant_damage` で死亡 | tick 関数（次の tick） | コマンドブロック | tick 関数（次の tick） |
| 同上 | tick 関数・`schedule` の関数・コマンドブロックが呼ぶ関数の `kill` | 次の行 | コマンドブロック | 次の行 |
| 同上 | tick 関数・コマンドブロックが呼ぶ関数の `damage … generic_kill` | 次の行 | コマンドブロック | 次の行 |
| 同上 | コマンドブロックの `kill` と、関数を呼ぶチェーンブロック | チェーンブロックの関数 | リピートのコマンドブロック | チェーンブロックの関数 |
| `custom:leave_game` | 退出 | tick 関数 | コマンドブロック | tick 関数 |

- 修正前は、すべての試行で Java と違った。
- 修正後の加算の時点は2通り。イベントで届くものは、採掘（[#1425](1425-mined-criteria.md)）と同じく、コマンドブロックのチェーンの後、tick 関数の前に加算する。`kill` と `damage` による死亡は、命令の直後に体力を読んでその場で加算し、同じ tick に届く `entityDie` では数えない。
- 全試行の後、死亡の値は死亡した回数と一致し、BE のスコアボードの値も同じだった。

## 確かめていないこと

- ランタイムを通らず BE のコマンドのまま残ったコマンドブロックの `kill` による死亡。`entityDie` を受けてから加算するため、Java で同じ tick の後のコマンドブロックが読む場合は、BE では遅れると考えられる（推定）。
- 攻撃・落下による死亡と、`kick` による退出の順。
- BE で `kill`・`damage` 以外の委譲したコマンドが、その場でプレイヤーを倒す場合。
