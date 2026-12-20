## scoreboard players の全保持者 `*`（#1060）

[score-wildcard](../../../scenarios/datapack/score-wildcard.json) で、防具立て1体と名前の保持者4つに関数から実行した結果を Java 26.3 で記録した（`score-wildcard.java.json`）。

- `*` の対象は、**どれかの目的にスコアを持つ保持者の全員**。操作する目的にスコアがなくても含む。`w` にだけ値がある `#c` も `set * u 7` で値を得て、戻り値は 35（7×5）になった。エンティティとオフラインの名前も含む
- 最後のスコアを `reset` された保持者は対象から外れる（`only_b` は 1）
- 対象が0件なら `set`・`add`・`remove`・`enable`・`operation`（targets 側・source 側）・`reset`・`execute store … score *` は失敗する（result・success とも 0）。このとき `operation #x v = * v` の `#x` に値は作られない
- `set`・`add`・`remove`・`operation` の戻り値は各対象の最終値の合計。`reset *`・`reset * <目的>` は、その目的に値があるかによらず対象の数。`enable` は新しく有効になった数で、0 なら失敗する
- `operation * u += #new w` の未設定の `#new` は、`w` に 0 が作られるが対象には含まれない（対象は実行前に決まる）。source 側の `*` は、その目的に値がない保持者にも 0 を作る
- `execute store result score * u run …` の対象も `run` の前に決まる（`run` の中で作った `#late` には入らない）
- 保持者を1つだけ取る `players get *`・`execute if score *`・`execute if score … = *` は構文としては通り、実行時に必ず失敗する。`execute unless score` も成立せずに失敗する
- 存在しない目的への操作は失敗する

### BE のランタイムで一致しない範囲

- **並び順。** Java の `*` の並びは追加順でも名前順でもなかった。コミットしていない調査用シナリオ（Java 26.3、`#h1`〜`#h8` に 1〜8 を設定）で、`operation #z q = * o` は 6、`operation * o >< #s q` の後は `#h3`=4、`#h4`=7、`#h5`=1、`#h6`=2、`#h7`=5、残りは 0 になった。ランタイムは Java の順を再現しない。結果が順に左右されるのは、`= *`・`><`・同じ目的で対象と source が重なる式など。コーパスの3行（`* -= _`・`_ > *`・`* += _`、どれも対象と source の目的が別か最大値）は順に左右されない
- **死んだエンティティ。** 同じ調査用シナリオで、防具立てを `kill` した直後の同じ関数の中で `set * k 1` の戻り値が 5 から 4 に減った。ランタイムは死んだエンティティのスコアを消さない（#1162）
- `scoreboard players list`（`*` を含む）はランタイムに実装がなく失敗する。Java でも `list *` は失敗する（result・success とも 0）。保持者を指定しない `list` は Java では対象の数を返す
