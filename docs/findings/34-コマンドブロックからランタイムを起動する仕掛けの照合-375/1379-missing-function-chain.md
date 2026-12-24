## 奥に存在しない関数の呼び出しと `data` への格納があるコマンドブロックのチェーン（#1379）

Java 26.3 と BDS 1.26.70.3 で、シナリオ [missing-function-chain](../../../scenarios/convert/missing-function-chain.json) と [entity-data-store-chain](../../../scenarios/convert/entity-data-store-chain.json) を記録し、変換して照合した（`packages/bridge/src/scenario/scenarios.servers.test.ts`。記録は同じ場所の `*.java.json`）。変換器は全部のチェーンをランタイムに振り分けた（`chainRoute: runtime`）。

### 存在しない関数・関数タグの呼び出し

- `function <存在しない関数>`・`function #<存在しないタグ>` は、その行だけが失敗する。関数の後ろの行と、呼び出し元の残りの行は動く
- `execute store result|success score … run function <存在しない関数>` は 0 を書く
- `execute if function`・`execute unless function` に存在しない関数を書くと、どちらも `run` の先が動かない
- `return run function <存在しない関数>` は関数をそこで終える。呼び出し元の `execute store` は値を書かない（先に入れた 7 のまま）。タグ、`return run execute if score … run function`、`return run execute if function <存在しない関数> …`、この関数を `return run` で呼ぶ関数でも同じ。普通の命令の失敗（`return run scoreboard players get` で値がない場合）は 0 を書く
- この終わり方をした関数を `execute if function`・`execute unless function` で調べると、どちらも成立しない。`return 3` の関数が後ろに並ぶタグでも同じ。一方 `execute store result … run function #<同じタグ>` は、後ろの関数の 3 を書く
- コマンドブロックが存在しない関数を呼ぶと、後ろの条件付きブロックは動かず、条件なしのブロックは動く

ランタイムは #1379 まで、`return run function <存在しない関数>` を `return fail` と同じに扱い、store に 0 を書いていた。

### `data` の中の値への `execute store … entity`

- `marker` と `interaction` の `data` の中の値に、`execute store result|success entity` で数を書ける。型は指定した型になり（`{switch:-1b,timer:2b}` に一致する）、途中の複合タグがなければ作る
- `byte 0.999999` で 3 を書くと 2 になる
- 格納する命令が失敗しても値は作られる（値の中身は確かめていない）
- 数の下のパス（`data.kept.under`、`kept` は int）には書かれず、元の値が残る
