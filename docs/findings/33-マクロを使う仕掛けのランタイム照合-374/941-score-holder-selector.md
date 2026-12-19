## スコア保持者のセレクタに穴があるマクロ行（#941）

Java 26.3 と変換後のランタイム（BDS 1.26.70.3）で、`$scoreboard players set @e[scores={id=$(v)}] votes 10` のような行を [macro-score-holders](../../../scenarios/datapack/macro-score-holders.json) で比べた（`bedrockRuntime: "actions"`、正解は `macro-score-holders.java.json`）。BDS の照合は3回連続で完全一致した（`packages/bridge/src/scenario/scenarios.servers.test.ts`）。

両方で確かめた挙動（実測）:

- `scores=` の範囲（`1`・`2..`）、タグ名の一部（`tag=holder_$(v)`）、引数全体（`$(t)`）に穴があるセレクタは、`set`・`add`・`operation`（対象と元）・`get`・`reset`・`execute if score` の保持者に使える
- 該当する保持者がいない値（`id=9`）でも、関数の他の行は動く
- 範囲として読めない値（`id=x`）では、関数の全行が動かない
- 1体だけの引数（`get` の対象）に、複数を指せるセレクタ（`@e[tag=holder]`、`@n[tag=holder,limit=2]`）を入れると、関数の全行が動かない

最後の点は、セレクタを受け付けるようにしただけの状態では BE が関数の先頭の行を実行し、Java とずれた（`scores.ran.#single` が Java 1、BE 2）。`expandMacro` で Java と同じく具体化を失敗させる。

Java 26.3 以外の版では記録していない。
