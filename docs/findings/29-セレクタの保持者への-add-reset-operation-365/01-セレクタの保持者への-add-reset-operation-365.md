## セレクタの保持者への add・reset・operation（#365）

[score-selector-holders](../../../scenarios/datapack/score-selector-holders.json) で、防具立て3体（`v` が 1・2・未設定）に関数から実行した結果を Java 26.3・26.2・1.21.11・1.21.4・1.20.6 で記録した。全5版で同じ結果だった（`score-selector-holders.java*.json`）。BDS 1.26.66.1 のランタイム（`bedrockRuntime: "actions"`）も 26.3 の記録と完全に一致した（3回連続）。

- `add @e[tag=p] v 10` の戻り値は、各対象の加算後の値の合計（11+12+10=33）。未設定の対象は 0 から加算された
- `operation @e[tag=p] v += #three result` の戻り値も各対象の演算後の値の合計（47）。`><` を `sort=nearest` の3体に行うと近い順に1体ずつ入れ替わり、`#swap` は 100 から最後の対象の元の値になった。戻り値は各対象に入った値の合計（164）
- 未設定の source を使う `operation` は、source を 0 として扱い成功し、source に 0 の値が作られた（セレクタと名前の保持者の両方）
- ゼロ除数の `/=` は失敗し（result・success とも 0）、3体の値は変わらなかった
- `reset @e[tag=p] w` は、値を持つ対象が1体でも、全員が未設定でも成功し、戻り値は対象の数（3）。目的なしの `reset` も対象の数（2）。名前の保持者の `reset #nobody w`・`reset #nobody` は値がなくても 1 で成功した
- 一致する対象がない `add`・`operation`・`reset` と、存在しない目的への `add`・`operation`・`reset` は失敗した（result・success とも 0）
- 配布マップ19本の実行行（`scripts/dump_commands.py`、115,487 行。`execute … run` は最後の `run` の後を見る）で、targets がセレクタの行は `add` 396（`@s` 230）、`reset` 106（目的指定あり 105）、`operation` 341（`@s` 261）。`enable` は 16
