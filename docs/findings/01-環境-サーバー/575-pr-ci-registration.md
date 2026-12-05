# PR head の CI 検索（#575）

2026-12-03、`gh version 2.92.0 (2026-04-28)` で実測。対象は PR #562 の head `e097b92399e2d6daeec531024f98e545f1030c41`。PR の変更や CI の起動は行っていない。

```sh
gh pr view 562 --json headRefOid,statusCheckRollup
gh run list -R tapu18/mc-je2be-map-converter --commit e097b92 --json databaseId,event,headSha
gh api 'repos/tapu18/mc-je2be-map-converter/actions/runs?head_sha=e097b92&per_page=100' --jq '.workflow_runs[] | {id,event,head_sha}'
gh run list -R tapu18/mc-je2be-map-converter --commit e097b92399e2d6daeec531024f98e545f1030c41 --json databaseId,event,headSha
gh api 'repos/tapu18/mc-je2be-map-converter/actions/runs?head_sha=e097b92399e2d6daeec531024f98e545f1030c41&per_page=100' --jq '.workflow_runs[] | {id,event,head_sha}'
```

- `statusCheckRollup` は `[]`。
- 短縮 SHA では `gh run list` は `[]`、API の抽出結果も空。
- 完全 SHA では両経路が同じ run `46933210825`（`workflow_dispatch`）1件を返した。`pull_request` はなかった。
- 今回の観測では、完全 SHA の `--commit` で既存実行を取りこぼす現象は再現しなかった。

回帰検証は `tools/wait-pr-ci.test.ts`（手動実行だけなら失敗、CLI 検索が空なら API 経由で待機）と `tools/agent-runner/runner.test.ts` の `reports missing pull_request CI after 15 minutes once per head and resumes when it appears`。
