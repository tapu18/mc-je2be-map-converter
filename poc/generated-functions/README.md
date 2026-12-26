# 関数を JS の関数に生成する（#1519）、クロージャに組み立てる（#1594）

今のランタイムは、変換時に作った中間表現（IR）を 1 行ずつ解釈する。同じ関数を変換時に JS の関数にしておくと、解釈の時間がどれだけ減るかを BDS で測る PoC。製品のソースと生成物の形式は変えていない。結果は [findings の #1519](../../docs/findings/08-性能/1519-generated-functions.md)。

## 仕組み

- `generate.ts`（Node）：変換済みの IR から、関数 1 本を JS の関数 1 つにする。`runtime.ts` は生成コードが使う BDS 側の補助で、状態・ホスト・セレクタ・委譲は製品のものを呼ぶ
- 扱えないものは今の解釈に戻す。行ごとの扱いは次のどれか

| 種類 | 生成コードにする範囲 |
| --- | --- |
| `full` | 行全体 |
| `native` | 委譲する BE コマンドの呼び出し以外 |
| `family` | `execute` の段。終端は製品の同期評価を直接呼ぶ |
| `term` | `execute` の段。終端は `executeCommand` で解釈する |
| `line` | なし（行ごと解釈） |

- マクロの関数と、コマンドブロックの中（書き込めない段階）からの呼び出しは、関数ごと解釈に残す
- 差し込みは `bundle.ts`。使い捨てのバンドルを作るときだけ、製品の `command.ts` と `session.ts` の 2 か所ずつを esbuild のプラグインで書き換える。書き換える箇所が見つからなければ失敗する
- 命令数・深さ・分岐数・時間の上限は生成コードも数える。時間は 16 命令ごとと、解釈や委譲に渡した後に確かめる。止まったときの関数・行・元の行は、生成コードに添える行の表から出す

## クロージャ（#1594）

パックの形式を変えない代替。変換時には何も作らず、BDS の中で、読み込んだ IR から行ごとのクロージャを組み立てる。結果は [findings の #1594](../../docs/findings/08-性能/1594-closures.md)。

- `closures.ts`：対象の形と、解釈に戻す行の決め方は `generate.ts` と同じ。段を後ろから順につないで 1 行を 1 つの関数にし、状態・ホスト・セレクタ・委譲は同じ `runtime.ts` の補助を呼ぶ
- 組み立ては、関数が初めて呼ばれたときに 1 本ずつ行う（行の復元の #774 と同じ）
- 段を通るごとに JS の呼び出しが深くなるので、入れ子が 32 段を超えた関数は解釈に戻す（`nesting`）。これがないと、`deep_steps` は BDS のスタックに 80 段までしか収まらない
- BE 側の実装（Tier3）で置き換えた関数は組み立てず、製品の経路に渡す（この経路を通すテストは書いていない）
- `closure-entry.ts` が変換したパックの `main.js` の代わりになる。ほかのファイルは変えない

3 つの方式は `runtime.ts` の `useMode` で切り替え、同じバンドルの中で比べる。

## 流し方

```sh
npx tsc -p poc/generated-functions                          # 型検査（npm run check には入っていない）
npx vitest run --config vitest.servers.config.ts poc/generated-functions
node poc/generated-functions/record.ts 3                    # BDS を 3 回起動して 3 つの方式を測り、results-1594.json に書く。ほかの作業の負荷が低いときに流す
JE2BE_GENERATED_LOAD_OUTPUT=$PWD/poc/generated-functions/load-results-1594.json \
  npx vitest run --config vitest.servers.config.ts poc/generated-functions/load.servers.test.ts
# 方式を絞るときは JE2BE_GENERATED_FORM=generated か closure
# 全 19 本は方式ごとに分けて流す（38 本を 1 回で流したとき、メモリ 8 GB の開発機でテストのプロセスがメモリ不足で止まった）
JE2BE_GENERATED_FORM=closure JE2BE_GENERATED_SCENARIOS=all npx vitest run --config vitest.servers.config.ts poc/generated-functions/scenarios.servers.test.ts
# 変換済みワールドの写しに生成コード（closure を付けるとクロージャ）を入れる。原本を渡さない
node poc/generated-functions/install.ts <変換済みワールドの写し> [closure]
# 変換済みワールドの全関数を、Script API のないホストで 3 つの方式で動かして比べる（読むだけ）
node poc/generated-functions/compare-world.ts <変換済みワールド>
```

| テスト | 確かめること |
| --- | --- |
| `equivalence.servers.test.ts` | Script API のないホストで、解釈と、生成コード・クロージャの結果・失敗の報告・変更の順・命令数と分岐数が一致する。クロージャの行の扱いの数が生成コードと同じ（サーバーは使わない） |
| `cost.servers.test.ts` | BDS で命令数・分岐数・停止する上限が一致する。記録モードでは時間を測る。`JE2BE_GENERATED_OVERFLOW=1` で、入れ子の上限を外したクロージャがあふれる深さを測る |
| `load.servers.test.ts` | 生成した関数の IR を落としたパックが読み込めて動く。クロージャでは全関数を組み立てられる。記録モードでは 4 つの形で読み込み時間を測る |
| `scenarios.servers.test.ts` | 既存シナリオの BDS の結果が、生成コード・クロージャを入れても Java の記録と一致する |

## 形

`workload.ts` の `shape` は、許諾作品 1 本目（[#1443](../../docs/findings/08-性能/1443-permitted-work-1-breakdown.md)）で費用の大きい 10 関数を見て、多い段と終端（storage の条件、`as`、`positioned`、`if block`、`if entity`、関数呼び出し、スコア演算、`tag`、storage への代入）を自作の名前・値・座標で並べたもの。作品の行は写していない。割合は目で合わせた近似で、作品そのものの時間は同じ文書の `runTick` の前後で見る。

## 制約

- 予算は生成コードに入るたびに数え直す。外側で解釈している実行の残りは引き継がない
- 条件は、分岐をすべて選んでから終端を順に動かす（Java と同じ）。読み取りをまとめるので、ホストの読み取りの順は解釈と違うことがある。変更の順は同じ
- 生成コードには、委譲や解釈に渡す行の IR も入る。IR と生成コードの両方を持つので、この PoC のパックは今より大きい
- 生成コードには、BE 側の実装（Tier3）で置き換えた関数を呼び分ける処理を入れていない

`results.json`・`load-results.json` は #1519 の記録で、今の版では測り直していない。#1594 の表は、同じコミットで 3 つの方式を測り直した `results-1594.json`・`load-results-1594.json` による。
