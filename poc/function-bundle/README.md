# 連続した委譲の行を `.mcfunction` 1 本で渡す（#1631）

同じ行を `runCommand` で 1 行ずつ渡す場合と、関数 1 本で渡す場合を BDS で比べる。製品は変えない。結果は[実測の記録](../../docs/findings/08-性能/1631-function-bundle.md)。

```sh
# 関数の動き（同期・順序・失敗・上限）と、2 通りの結果が同じことの確認（CI と同じ。時間は期待値にしない）
npx vitest run --config vitest.servers.config.ts poc/function-bundle/function-bundle.servers.test.ts
# 時間の記録（5 巡。results.json はこれを 3 回）
JE2BE_BUNDLE_OUTPUT=<出力.json> npx vitest run --config vitest.servers.config.ts poc/function-bundle/function-bundle.servers.test.ts
# 変換済みワールドの、連続する委譲の行。数だけを出す（results.runs.json）
node poc/function-bundle/analyze.ts <変換済みワールド> [<profile:tick --modes unchanged の report.json>]
```

| ファイル | 内容 |
| --- | --- |
| `lines.ts` | 比べる行と、関数の動きを見る関数 |
| `probe.ts` | パックのスクリプト。呼び方 6 通りを、1 巡ごとに順番を変えて測る |
| `results.semantics.json` | 関数の動き（テストの期待値） |
| `results.json` | 3 回分の時間（1 回の呼び出しの ms） |
| `results.runs.json` | 許諾作品 1 本目の行のまとまりの数 |
