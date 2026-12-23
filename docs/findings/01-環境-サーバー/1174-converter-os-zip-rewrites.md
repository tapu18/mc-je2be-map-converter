# 配布 ZIP と Tier3 書き直し（--rewrites）の Windows・macOS での変換（#1174）

`tools/converter-smoke.ts` で作る合成ワールド（Java 26.3）を、日本語の Windows で作った配布 ZIP を真似た形で包み、BE 側の TypeScript 実装（`kind: "bedrock"`）を含む書き直しの束と一緒に `npm run convert:world -- <ZIP> --out <.mcworld> --rewrites <束>` で変換した。

- ZIP: 名前は CP932（2バイト目が `\` の「ソ」を含む「配布ワールド_ソ」）、UTF-8 フラグなし、`\` 区切り、`配布ワールド_ソ\smoke world\level.dat` の入れ子。ZIP 自体の名前は `配布 ワールド.zip`（日本語と空白）
- 書き直し: `team add smoke` だけの関数を、BE 側の実装で置き換える 1 件

## 結果

| 環境 | ZIP の展開 | 書き直し | 要対応の警告 | 実行 |
| --- | --- | --- | --- | --- |
| Linux x64（ローカル、WSL2） | 成功 | 採用（型検査・バンドルを通過） | 0 件 | — |
| `windows-latest`（既定のシェル PowerShell 7） | 成功 | 採用 | 0 件 | [51310378768](https://github.com/tapu18/silkport/actions/runs/51310378768)（`3dbf4f3c`、手動実行） |
| `macos-latest`（bash） | 成功 | 採用 | 0 件 | 同上 |

- 根拠: ワークフローの `配布 ZIP と書き直しの変換結果を検査`（`node tools/converter-smoke.ts output <.mcworld> tier3`）。レポートの `rewrites` が `smoke-bedrock: adopted`、パックのスクリプトに BE 側の実装があり、`severity: "action"` の警告が 0 件で、`TIER3_BEDROCK_IMPLEMENTATION` がある
- adm-zip は項目名の `\` を `/` に置き換え、CP932 の「ソ」の2バイト目（0x5C）まで壊した（ローカル、adm-zip 0.6.1）。そのため smoke は無圧縮の ZIP を直接書く

## 型検査のエラーのパス

`bedrock-rewrites.ts` の tsc の診断は、修正前は Linux でも `../../../../check.ts(3,14): error TS2322` のようにカレントディレクトリからの相対パスで出ており、一時ディレクトリを取り除く `replaceAll(work, "")` は効いていなかった（ローカル、修正前の `06efdcc2`）。tsc を一時ディレクトリで実行するように変え、`check.ts(3,14)` の形になった（`bedrock-rewrites.test.ts`）。
