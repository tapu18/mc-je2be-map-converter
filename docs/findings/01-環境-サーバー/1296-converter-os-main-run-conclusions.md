# main の Converter OS の失敗の形（#1296）

2026-12-24 に、main の `Converter OS` の push・schedule 実行のうち、成功以外で終わった 8 件（2026-12-23T18:42Z〜2026-12-24T03:18Z、すべて試行 1）のジョブを調べた。

```sh
gh run list --workflow converter-os.yml --branch main --limit 15 --json databaseId,attempt,event,status,conclusion
gh api 'repos/tapu18/silkport/actions/runs/<run ID>/jobs?filter=all'
gh api repos/tapu18/silkport/check-runs/<job ID>/annotations
```

- 8 件とも `convert / windows-latest` は成功し、`convert / macos-latest` がステップ 0 件の `cancelled` だった。ステップが始まってからの失敗は 0 件。
- **ジョブが `cancelled` でも、実行全体の結論は 2 通りある。** 6 件は `failure`、2 件は `cancelled`。
  - `failure` の実行のうち、注記を取得できた 2 件（51499133634 の push、51464448636 の schedule）は `The job was not acquired by Runner of type hosted even after multiple attempts`。残り 4 件（51490470038、51474716758、51462884123、51412766034）は API の接続エラーで注記を確かめていない。
  - `cancelled` の 2 件（51460381982、51409803317）は `Canceling since a higher priority waiting request for converter-os-refs/heads/main-push exists`。新しい push の実行に追い越されたもの（`concurrency` の `cancel-in-progress`）。

ステップ 0 件の `cancelled` だけではランナー未割り当てと追い越しを区別できず、注記が要る。管理プログラム（`tools/agent-runner/converter-os.ts`）はこの形で判定する。
