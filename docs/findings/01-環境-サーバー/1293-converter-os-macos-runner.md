# Converter OS の macOS ジョブの失敗の内訳（#1293）

2026-12-23 に、`Converter OS`（`.github/workflows/converter-os.yml`、#929）の実行をすべて集計した。ワークフローを追加した #929（2026-12-19T17:00Z）から 2026-12-22T22:52Z までの 33 実行で、すべて `pull_request`。試行（`run_attempt`）は OS ごとに延べ 55 回。

```sh
gh api --paginate 'repos/tapu18/silkport/actions/workflows/converter-os.yml/runs?per_page=100' \
  --jq '.workflow_runs[] | [.id, .event, .run_attempt, .conclusion, .created_at, .head_branch] | @tsv'
# 各実行について、すべての試行のジョブとステップ数・失敗したステップ
gh api --paginate "repos/tapu18/silkport/actions/runs/<id>/jobs?filter=all&per_page=100" \
  --jq '.jobs[] | [.run_attempt, .name, .conclusion, (.steps|length), ([.steps[]|select(.conclusion=="failure")|.name]|join(";"))] | @tsv'
```

| ジョブ | 延べ試行 | 成功 | ステップの途中で失敗 | ステップ 0 件で `cancelled` |
| --- | ---: | ---: | ---: | ---: |
| `convert / windows-latest` | 55 | 54 | 1 | 0 |
| `convert / macos-latest` | 55 | 30 | 1 | 24 |

- ステップの途中で失敗したのは両 OS とも同じ 1 試行（実行 50514455398、#929 のブランチ、`BDS・Carpet などを取得していないことを検査`）。**macOS だけがコード起因で落ちた試行は 0 件。**
- ステップ 0 件の `cancelled` は 9 実行・延べ 24 試行で、すべて macOS。同じ試行の windows はすべて成功した。失敗の理由は `The job was not acquired by Runner of type hosted even after multiple attempts`（#1245 のコメント）。
- 2026-12-23 時点で、`Converter OS` の実行は `pull_request` 以外になかった（main への push・夜間の実行は、このワークフローに未設定だった）。

この結果から、PR では `windows-latest` だけを流し、`macos-latest` は main への push・夜間・手動実行で確かめる形にした（#1293）。期間が 4 日と短いので、macOS だけで壊れる変更が今後もないとは言えない。
