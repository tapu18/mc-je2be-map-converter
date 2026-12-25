# 未対応のチェーンを止める行の一覧（#1385）

許諾作品の巻き戻しサテライト ver1.4（作者 Sukyakura、JE 1.20.4）を `analyzeWorldConversion` で判定した。Chunker と BDS は動かしていない。自作のチェーンでの根拠は [command-chains.test.ts](../../../packages/converter/src/command-chains.test.ts) の「lists every line that stops an unsupported chain」。

- 変換器 `1172a13b`（#1379 の修正前）の写しに一覧の収集を当てると、tick の起点（`function system:tick`）の `stops` は 25 行になった。`reason` に出るのは、そのうち `two:tick` の 1 行だけだった。

| 関数 | 行数 | 理由 |
| --- | ---: | --- |
| `teleport:tick` | 18 | 呼び出し先の関数が見つからない |
| `advancement:lever` | 4 | 数値の `store … entity` が未対応 |
| `two:tick`・`button:tick`・`advancement:tick` | 各 1 | 呼び出し先の関数が見つからない |

- `a3170317` に同じ変更を当てると、同じチェーンは `runtime` になり、`stops` は付かない。残る 2 本は `native` だった。
- 判定全体の時間は 3.8 秒（`1172a13b`）と 5.2 秒（`a3170317`）だった（各 1 回）。
