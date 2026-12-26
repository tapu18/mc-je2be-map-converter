# 機械で作った命令による Java と中核ランタイムの照合（#1494、#1598）

ホストの状態に依存しない命令の列を seed から作り、Java 版サーバーと中核のランタイム（`packages/core`）で流して、1 手ごとに成否・結果・状態を比べる。人が形を選んで書くシナリオ（[scenarios.md](scenarios.md)）では見つからない差を探すためのもの。BDS は使わない。PR の CI では流さず、スコア・storage・NBT の列（`fuzz:commands`）だけを週 1 回の定期実行で流す（下記）。

## 使い方

`npm run setup:servers` が済んでいること。1,000 列で約 25 秒かかる。ほかの実サーバーのテストが動いていれば、終わるまで待つ。

```sh
npm run fuzz:commands -- --seed 1 --count 1000                      # 作って Java と比べる
npm run fuzz:commands -- --java 1.20.4 --seed 1 --count 1000        # 固定版以外の Java と比べる（先に npm run setup:grammars -- 1.20.4）
npm run fuzz:commands -- --seed 1 --only 248                        # 1 列だけを再現し、差をすべて表示する
npm run fuzz:commands -- --seed 1 --record /tmp/r.json --out /tmp/d.json # Java の記録と、差の一覧を残す
npm run fuzz:commands -- --replay /tmp/r.json                       # 記録を使い、Java を起動せずに中核だけを比べ直す
```

`--java` の版は、Java のサーバー、中核に渡す文法と版、作る命令の書き方に使う。1.21.5 より前の版では、その版が読めない型の混ざったリストと、文字列になる数の書き方（`1e3`・`0x1F` など）を作らない。わざと混ぜる少しの値だけは残り、`accepts-invalid` に数える。`--replay` は記録にある版を使う。

関数の制御フロー・マクロ・`schedule` は別の入口で流す（1,000 列で約 35 秒）。`--seed` などの引数は同じ。ただし `--java` はなく、固定版だけで流す。

```sh
npm run fuzz:functions -- --seed 1 --count 1000                     # 小さなパックを列ごとに作り、Java と比べる
npm run fuzz:functions -- --seed 1 --only 248                       # 1 列だけを再現し、差と、作った関数・タグの全文を表示する
npm run fuzz:functions -- --programs /tmp/minimal.json              # 手で書いた列（--record の programs と同じ形）を流す。最小の形の確認に使う
```

列は seed・番号・書き方（1.21.5 より前か以降か）だけで決まる。ただし生成器を変えると、同じ seed でも別の列になる。後で確かめる差は、命令と直前の状態を Issue に写すか、`--record` の記録を残す。

## 出力

差は「直前の状態と命令 1 つ」の形で 1 件ずつ出る。差が出るたびに中核の状態を Java の記録に合わせ直すので、前の差は後ろの手に影響しない（予約の中身は Java から読めないので、`schedule` の列は最初の差で止める）。

| 種類 | 意味 |
| --- | --- |
| `silent` | 何も知らせずに、成否・結果・状態のどれかが違う |
| `rejects-valid` | Java が読む命令を中核が拒む |
| `accepts-invalid` | Java が構文の誤りとして拒む命令を中核が読む |
| `unsupported` | 中核が「未対応」と知らせて失敗する。`fuzz:functions` では、変換レポートに警告が出る関数を動かした手も入る |

`fuzz:commands` の終了コードは、既知の差を除いて差が 0 なら 0、差があれば 1。`fuzz:functions` は差があっても 0。同じ原因の差が何十件も出るので、まず短い列から原因を見て、最小の形を Java で確かめてから起票する。

## 既知の差

開いている Issue で追跡している差は、`tools/command-fuzz-known.ts` に Issue の番号と形で書き、件数だけを表示する。

| Issue | 差 | 除く版 |
| --- | --- | --- |
| #553 | 小数の `string` の表記（中核が未対応と知らせる） | すべて |
| #1645 | int の下限を下回る `data get` の結果と、byte・int の配列に書く値 | 1.21.5 より前 |
| #1646 | 混ざったリストと `bool()` を中核が読む | 1.21.5 より前 |
| #1647 | 型の違うリストに要素を作る命令で Java が例外を出す | 1.21.5 より前 |
| #1648 | 失敗した `insert` の後、空のリストが型を覚える | 1.21.5 より前 |
| #1649 | 途中のフィルタが作成で一致しなくなるパスへの `append`・`prepend`・`insert` | すべて |

- 新しい原因は、起票してから番号つきで足す。直した Issue の除外は、直す PR で外す。残すと、後で戻っても気づけない。
- 除外は形で見分ける。1 手に既知の原因と新しい原因が重なると、新しい方は数えられない。`--only` は既知の差も詳しく出し、`--out` にはすべての差が入る。

## 定期の実行

`Version canary`（`.github/workflows/version-canary.yml`、毎週月曜）の `command-fuzz` ジョブが、固定版と 1.20.4 を 1,000 列ずつ流す。seed はワークフローの実行番号で、週ごとに変わる。候補の版は使わない。定期実行で失敗すると、`report` ジョブが Issue「機械で作った命令の照合: 定期実行が失敗」を作る（開いていればコメントする）。

失敗したときは、次の順に見る。

1. ジョブのログ。`新しい差: N` が 0 でなければ、下に種類ごとの差が 5 件まで出る。この行がなければ、準備か Java の起動の失敗
2. artifact `command-fuzz`。`fixed.json`・`1.20.4.json` が Java の記録、`*-differences.json` が差の全件
3. 手元で `npm run fuzz:commands -- --replay <記録>` を流す。Java を起動せずに同じ差が出る
4. 最小の形を Java で確かめ、原因ごとに起票して除外に足す。前に直した原因が戻っていれば、除外に足さずに直す

このジョブだけを手動で流すには、次を実行する。

```sh
gh workflow run version-canary.yml --ref main -f only_fuzz=true
```

## 作る命令

- `scoreboard players operation`（全演算子、境界値、0 除算、値のない保持者）と `set`・`add`・`remove`・`get`・`reset`
- `data modify storage` の `set`・`merge`・`append`・`prepend`・`insert`（`value`・`from`・`string` と範囲）、`data merge`・`remove`・`get`
- `execute store result|success storage` の 6 つの型と倍率、`execute if|unless data storage`

最初に置いた値をたどってパスと条件を作るので、多くの命令が実在する値に当たる。実在しないキー、範囲外の番号、Java が拒む数の書き方も少し混ぜる。

`fuzz:functions` は、列ごとに名前空間を分けて、関数 2〜4 個・タグ 3 個のパックを作り、外から 5〜6 回呼ぶ。

- 制御フロー：`function`、`return <値>`・`return fail`・`return run`（入れ子を含む）、`execute if|unless function … run`、`execute store result|success … run function`、条件つきの呼び出し、関数タグ、再帰
- マクロ：`$` の行と、`function … {…}`・`with storage`。引数は全部の数の型・文字列・複合・リストで、足りない引数、空白や引用符の入った引数、置き換えた後に構文が壊れる行を混ぜる
- `schedule function`（`append`・`replace`）と `schedule clear`：ゲーム時間を止めて、1 手ごとに 1 tick 進める。予約の結果（時刻）も比べられるよう、中核の時刻を Java に合わせてから始める
- 存在しない関数、Java が構文の誤りで読み込まない関数と、それを参照するタグ

どの関数も、残りの呼び出し回数を先頭で 1 減らし、使い切ったら `return` する。1 手で本体まで動く関数は 12 個までなので、再帰しても止まる。関数は通った場所を storage の `log` に残すので、どこで分かれたかが差に出る。

エンティティ・ブロック・プレイヤーを読む命令は作らない（中核だけでは流せない）。

中核には、変換後のパックと同じく、正規化と IR の直列化を通した命令を渡す。関数とタグは、製品の変換器の処理（`compileFunction`・`settleFunctionTags`）で読む。

## ファイル

| パス | 内容 |
| --- | --- |
| `tools/command-fuzz.ts` | 入口。Java の起動と記録、表示 |
| `tools/command-fuzz-generate.ts` | 列の生成 |
| `tools/command-fuzz-compare.ts` | 中核での実行と比較 |
| `tools/command-fuzz-known.ts` | 既知の差の除外と終了コード（`fuzz:commands` だけ） |
| `tools/command-fuzz-functions.ts`・`-generate.ts`・`-compare.ts` | 関数の列の入口・生成・比較 |

結果は findings にある：[スコア・storage・NBT](findings/05-コマンドの意味の違い/1494-command-fuzz.md)、[差を直した後と 1.20.4](findings/05-コマンドの意味の違い/1597-command-fuzz-versions.md)、[関数とマクロ](findings/05-コマンドの意味の違い/1598-function-fuzz.md)。
