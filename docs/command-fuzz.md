# 機械で作った命令による Java と中核ランタイムの照合（#1494）

スコア・storage・NBT だけを読む命令の列を seed から作り、Java 版サーバーと中核のランタイム（`packages/core`）で流して、1 手ごとに成否・結果・状態を比べる。人が形を選んで書くシナリオ（[scenarios.md](scenarios.md)）では見つからない差を探すためのもの。BDS は使わない。CI では流さない。

## 使い方

`npm run setup:servers` が済んでいること。1,000 列で約 25 秒かかる。ほかの実サーバーのテストが動いていれば、終わるまで待つ。

```sh
npm run fuzz:commands -- --seed 1 --count 1000                      # 作って Java と比べる
npm run fuzz:commands -- --seed 1 --only 248                        # 1 列だけを再現し、差をすべて表示する
npm run fuzz:commands -- --seed 1 --record /tmp/r.json --out /tmp/d.json # Java の記録と、差の一覧を残す
npm run fuzz:commands -- --replay /tmp/r.json                       # 記録を使い、Java を起動せずに中核だけを比べ直す
```

列は seed と番号だけで決まる。ただし生成器を変えると、同じ seed でも別の列になる。後で確かめる差は、命令と直前の状態を Issue に写すか、`--record` の記録を残す。

## 出力

差は「直前の状態と命令 1 つ」の形で 1 件ずつ出る。差が出るたびに中核の状態を Java の記録に合わせ直すので、前の差は後ろの手に影響しない。

| 種類 | 意味 |
| --- | --- |
| `silent` | 何も知らせずに、成否・結果・状態のどれかが違う |
| `rejects-valid` | Java が読む命令を中核が拒む |
| `accepts-invalid` | Java が構文の誤りとして拒む命令を中核が読む |
| `unsupported` | 中核が「未対応」と知らせて失敗する |

終了コードは差があっても 0。同じ原因の差が何十件も出るので、まず短い列から原因を見て、最小の形を Java で確かめてから起票する。

## 作る命令

- `scoreboard players operation`（全演算子、境界値、0 除算、値のない保持者）と `set`・`add`・`remove`・`get`・`reset`
- `data modify storage` の `set`・`merge`・`append`・`prepend`・`insert`（`value`・`from`・`string` と範囲）、`data merge`・`remove`・`get`
- `execute store result|success storage` の 6 つの型と倍率、`execute if|unless data storage`

最初に置いた値をたどってパスと条件を作るので、多くの命令が実在する値に当たる。実在しないキー、範囲外の番号、Java が拒む数の書き方も少し混ぜる。エンティティ・ブロック・プレイヤーを読む命令、マクロ、関数の制御フローは作らない。

中核には、変換後のパックと同じく、正規化と IR の直列化を通した命令を渡す。

## ファイル

| パス | 内容 |
| --- | --- |
| `tools/command-fuzz.ts` | 入口。Java の起動と記録、表示 |
| `tools/command-fuzz-generate.ts` | 列の生成 |
| `tools/command-fuzz-compare.ts` | 中核での実行と比較 |

最初の結果は [findings](findings/05-コマンドの意味の違い/1494-command-fuzz.md) にある。
