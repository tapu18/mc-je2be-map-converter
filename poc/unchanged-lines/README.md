# 前の tick と同じ状態を読んだ行（#1518）

毎 tick 動く関数の行のうち、読んだ状態が前の tick と同じ行がどれだけあるかを数える。行は飛ばさない。全部実行して、同じ行・同じ実行文脈・同じ順番の前の tick の実行と比べる。結果は[実測の記録](../../docs/findings/08-性能/1518-unchanged-lines.md)。

```sh
# 数え方の検証、変更を知らせるイベントの観測、合成関数の小さい計測（CI と同じ）
npx vitest run --config vitest.servers.config.ts poc/unchanged-lines/unchanged-lines.servers.test.ts
# 合成関数（../function-tick-cost の 5 行の繰り返し）の記録
JE2BE_UNCHANGED_OUTPUT=<出力.json> npx vitest run --config vitest.servers.config.ts poc/unchanged-lines/unchanged-lines.servers.test.ts
# 変換したワールド
npm run profile:tick -- --converted <変換済みワールド> --out <新しいディレクトリ> --modes plain,unchanged
```

## しくみ

- `packages/bridge/src/line-hooks.ts` が、計測用に複製したバンドルに、関数の行の始まりと終わり、エンティティの選択の境界を差し込む。製品のバンドルとソースは変えない。境界が見つからなければ失敗する
- `packages/runtime-host/src/probe/unchanged-lines.ts` が、スコア・storage・ホスト操作・エンティティの属性の読み書きを行ごとに記録する。BE に委譲するコマンド（`tag @e[…]` など）は中で何を読むか見えないので、先に同じセレクターを中核で解き、選ばれたエンティティと、`tag` ならタグの有無、`tp` なら位置を読んだ物に加える
- 記録は行の実行より重く、その費用の一部は行の時間と分けられない。そこで前半の tick で記録し、後半の tick は行の時間だけを測る。行（関数と行番号）の時間を、その行が前半で各区分になった回数の割合で分ける（`timed`）。割合にはこれを使う

## 区分

| 区分 | 意味 |
| --- | --- |
| `same none` | 読んだ状態も結果も同じで、世界を変えなかった（0 体への `tag`、すでに同じ値の `scoreboard players set` を含む）。飛ばす候補 |
| `same write` | 読んだ状態も結果も同じだが、値を変えた。飛ばすなら、同じ書き込みを代わりに行う必要がある |
| `same once` | 同じだが、音・粒子・メッセージ・召喚のように 1 回ごとに効果がある |
| `diverged` | 読んだ状態は同じなのに、結果か書き込みが違った。飛ばすと壊れる |
| `changed` | 読んだ状態が違った |
| `new` | 前の tick に、同じ文脈で実行されていない |

| 数え方 | 「同じ状態」の意味 |
| --- | --- |
| `strict`（厳しい） | 行が見た値がすべて同じ。セレクターが候補から外したエンティティの値も含む |
| `loose`（緩い） | セレクターは、選んだ結果が同じならよい |
| `kept`（書き込みなし） | `strict` のうち、読んだ物が前回の実行から一度も書かれていない。毎 tick 付けて外すタグのように、値が戻る物は `touched` になる。変更の通知で飛ばす行を決める方式に近い |
