# execute score のセレクタ保持者（#605）

Java 26.3 と BDS 1.26.66.1。根拠は
`scenarios/datapack/execute-score-holders.json` と同名の `.java.json`、
`packages/bridge/src/execute-score-holders.servers.test.ts`。

- `if|unless score` の単一保持者には `@s`、`@p`、`@r`、`@e[limit=1]` を使える。
  比較演算子 `=`・`<`・`<=`・`>`・`>=` の両辺ともセレクタを評価する。
- 選択された保持者にスコアがなければ `if` は失敗、`unless` は成功する。
  一方、セレクタが0体なら両方とも失敗する。
- `@e`・`@a` のように複数対象になり得る条件のセレクタは、実際の対象が1体でも
  Java が `Only one entity is allowed` と構文拒否する。左右どちらも同じ。
  これは関数全体の読み込みを妨げるため、比較シナリオには入れず、Java直接テストで確かめる。
- `store result|success score` は複数保持者全員に同じ結果を書く。
  コマンド失敗時はどちらも0。対象が0体なら後続の `run` も実行しない。
- store の対象はその修飾子を通った時点で確定する。後続のコマンドが対象を移動させたり、
  選択用タグを外したりしても、元の保持者へ書く。後続の条件で分岐を打ち切る場合は書かない。
- Javaでは削除されたエンティティのUUID保持者にも書く（直接テストで `kill` の結果1を取得）。
  比較シナリオではプレイヤー死亡後の名前保持者に関数の戻り値29を書けることも照合する。
  非プレイヤー削除後のランタイムIDへの書き込みは
  `runtime-execute-score.data.test.ts` で、実体一覧から対象を除去して確認する。

ランタイムは既存の `scoreHolder` と同じく、非プレイヤーはホストのエンティティID、
プレイヤーはプレイヤー名を保持者キーにする。Java UUID文字列によるBE実体の直接参照は、
既存の `scenarios/scores/uuid-holder.json` に記録された差分の範囲であり、
削除後の非プレイヤーのスコアをUUID文字列で読むBEシナリオとはしていない。
