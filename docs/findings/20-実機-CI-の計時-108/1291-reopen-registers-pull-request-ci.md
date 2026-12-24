# PR を閉じて開き直すと同じ head に pull_request の CI が登録される（#1291）

`ci.yml` の `on: pull_request`（`types` の指定なし）で、PR を閉じて開き直したときに CI の実行が登録されるかを確かめた（2026-12-24、draft の PR #1395）。

| 時刻（UTC） | 操作・観測 |
| --- | --- |
| 04:33:52 | push と PR 作成で run 51510116663 が登録された（head `b4ebaf8b`） |
| 04:37:40 以降 | `gh pr close 1395 && gh pr reopen 1395` |
| 04:37:46 | 同じ head に `pull_request` の run 51510673588 が登録された |

head は base を含み、競合はなかった。CI が登録されなかった head で復旧するところは、この実測に含まない。`gh pr update-branch` の新しい head に CI が登録される例は #1291 の本文にある（PR #1271・#1238）。

管理プログラムはこの操作を、CI が未登録の PR の起こし直しに使う（`tools/agent-runner/review.ts`）。
