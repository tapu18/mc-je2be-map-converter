# 開発の進め方（複数エージェント向け）

複数のAIエージェントが並行して開発し、人は判断と実機確認を担う。作業の正本は GitHub の Issue と PR で、リポジトリ内の文書は設計（`design.md`）と実測した事実（`findings.md`）を持つ。

定期巡回で Codex / Claude Code / Antigravity CLI を起動する管理プログラムは [agent-runner.md](agent-runner.md) を参照。`npm run agents -- --dry-run` で候補を確認できる。

## 役割

所有者（人）・PM（AI）・worker（AI）の3つ。責任、してよいこと・しないこと、受け渡しの形は [roles.md](roles.md) に定める。この文書の手順は、主に worker が Issue を完了させるためのもの。

## 管理の単位

- **マイルストーン**：段階（段階1〜3、`design.md` 7章）と、段階に属さない横断。旧 M0〜M5 は閉じた
- **Issue**：1つのPRで完了できる作業。完了条件は機械的に確かめられる形で書く
- worker の Issue の完了条件に、時間の経過を待つ観測（定期実行の結果や数日分の記録など）を入れない。観測が必要なら、仕組みを入れる Issue と観測する Issue に分ける。観測する Issue は `status:blocked` にし、解除条件に日時を書き、PM 巡回が確認する。
- **ラベル**

| ラベル | 意味 |
| --- | --- |
| `status:ready` | 着手可能。担当なし |
| `status:in-progress` | 作業中。担当は Issue の `claim:` コメントで示す |
| `status:in-review` | PR を提出済み。CI やレビュー待ち。マージされると Issue は閉じる |
| `status:paused` | 中断。再開手順が Issue のコメントにある |
| `status:blocked` | 他の Issue か人の判断を待っている |
| `needs-approval` | 所有者の判断待ち（判断の Issue）。判断が出るまでその Issue には着手しない |
| `owner-task` | 所有者にしかできない作業（プレイ確認、作者への依頼など） |
| `owner-inbox` | 判断の受付（ピン留めの Issue、1件だけ。[roles.md](roles.md#判断の受付)） |
| `type:*` / `area:*` | 種類と分野 |

## 作業の流れ

### 1. 着手する

1. `gh issue list --label status:ready --milestone "<現在の段階>"` から選ぶ。`needs-approval` が付いたものや、依存（Issueの「依存」欄）が終わっていないものは選ばない。
2. ラベルを `status:in-progress` に付け替え、`claim: <エージェント名>（ブランチ <ブランチ名>）` とコメントする。
3. コメントを読み直し、自分より前に別の `claim:` があれば手を引く（先に書いた方が担当）。
4. エージェント名は作業ごとに一意にする（例：`claude-poc-tick`）。全員が同じGitHubアカウントを使うため、assignee では区別できない。

### 2. 作業する

- **worktree を分ける。** 同じディレクトリで複数のエージェントが作業しない。
  ```sh
  tools/new-worktree.sh <Issue番号>
  cd ../je2be-<Issue番号>
  ```
- ブランチ名は `<Issue番号>-<短い説明>`（例：`3-poc-tick-order`）。
- 1コミット1目的。`npm run check` が通る状態でコミットする。
- こまめに push する。途中で止まっても、別のエージェントがブランチから再開できるようにするため。
- 区切りごとに、Issue に進捗コメント（何をしたか、何を確かめたか、次の一手）を書く。
- 実測した事実は `docs/findings/` の分類に Issue 番号と話題を含む新しいファイルを作り、根拠（テスト名、コミット）付きで記録する。分類は [索引](findings.md) を参照し、索引の編集は不要（個別ファイルへのリンクは書かない。新しい分類ディレクトリを作るときだけ一覧に足す。`tools/findings-index.test.ts` で検査）。設計に関わるものは `docs/design.md` にも反映する。
- 作業中に見つけた別の作業は、新しい Issue にする。今の PR に混ぜない。起票は下記「[別の作業を起票する](#別の作業を起票する)」に従う。

#### 別の作業を起票する

並行する worker が同じ事象を別々に起票し（#1143 と #1092、#1150 と #1093、#1155 と PR #1149）、マイルストーンのない Issue が巡回の候補から漏れた（#1050、#1143 ほか）ことへの規則（#1025）。

1. **重複を確かめる。** 起票の前に `gh issue list --state all --search "<語>"` と `gh pr list --state open --search "<語>"` で、既存の追跡 Issue と並行する PR を探す。既にあれば新規に起票せず、その Issue に実行 URL と観測した事実をコメントする。
2. **`status:*` を付けない。** 状態は PM が分類する（例外は「[main で毎回落ちるテストを PR の CI で見つけたら](#main-で毎回落ちるテストを-pr-の-ci-で見つけたら)」と「[隔離の Issue](#隔離の-issue)」だけ）。次の段階であることが明確な残作業に限り、`status:blocked` を付け、本文に `Depends on: #423`（現段階の締め）を書いてよい。次の段階の Issue に `status:ready` は付けない。依存が1つだけだと、その依存が閉じた時点で自動で `status:ready` になる（#1050）。
3. **マイルストーンを必ず付ける。** バグ・CI の揺れ・構成・テスト基盤は `横断: テスト・構成・配布`、現段階の締めを妨げるものだけ現段階、拡張は次の段階（`段階2 静的処理の拡大` など）。
4. **完了条件はヘッドレスで確かめられる形にする。** `npm run check` や実サーバーテストで機械的に確かめられる条件に限る。実クライアントでの描画・プレイ確認など人にしかできない確認は、既存の `owner-task` の Issue（#421・#48 など）か別の `owner-task` の Issue に分ける（#1053）。
5. **上流のゲートへの接続を引き継ぐ。** 調査 Issue から現段階の必須の実装 Issue を切って調査 Issue を閉じるときは、調査 Issue に依存していた上流の Issue（#48・#423 など）の `Depends on:` へ新しい Issue をつなぐ必要があることを、調査 Issue と新しい Issue にコメントする。付け替えは PM が行う。
6. **許諾作品から見つけた作業は、汎用の形で書く**（所有者の判断、#1373。[設計原則](design.md#3-設計原則) 9）。
   - 完了条件の主は、自作シナリオの結果が Java の記録と一致することにする。「許諾作品の変換レポートで警告が消える」は、手元の確認として添える（例：#1414）
   - 作品の名前・座標・関数名・タグ名に依存する直し方にしない。製品のコードとテストに作品の固有名を書かない
   - 作品に固有で、汎用の形にできない残りだけを Tier3 に回す

#### 担当外の CI の揺れ

PR の CI が、担当 Issue の変更と無関係な既存テストの揺れで失敗したら、そのテストの修正を今の PR に混ぜない（PR #1149 と #1155 の二重作業）。

1. 上記の手順で追跡 Issue を探し、あればその Issue に、なければ新しく起票して、実行 URL と失敗したテスト名を記録する。
2. 失敗したジョブを再実行して（`gh run rerun <run ID> --failed`）、自分の変更による失敗でないことを切り分ける。管理プログラムが起動した worker は、再実行の完了を待たずに終了する。
3. 再実行しても同じテストが失敗し、自分の変更と関係がありそうなら、担当の作業として原因を調べる。
4. 変更と関係のない PR を落とした回数が 2 回に達したら、「[隔離の Issue](#隔離の-issue)」を起票する。

#### main で毎回落ちるテストを PR の CI で見つけたら

担当の変更と関係がなく、揺れでもなく、main でも毎回落ちるテストは、直るまでほかの PR も止める。状態ラベルのない Issue は PM 巡回まで誰も着手しないため、2026-12-24 は PR 9 本が最長約 10 時間止まった（#1493）。見つけた worker が、次の手順で着手できる状態の Issue にする。修正は今の PR に混ぜない。

1. **main の先端で再現を確かめる。** `git fetch origin main` の後、`origin/main` のコードで落ちたテストだけを流す。再現しなければ、この節ではなく「[担当外の CI の揺れ](#担当外の-ci-の揺れ)」に従う。
2. 「[別の作業を起票する](#別の作業を起票する)」の手順で既存の Issue を探す。`agent-runner full CI run` で始まる復旧 Issue があれば、それを使う。
3. なければ起票し、`status:ready`・`priority:high`・`type:bug` とマイルストーンを自分で付ける。付けてよいのは、再現を確かめ、落ちたテスト名か修正案が本文にある場合に限る。既存の Issue に状態ラベルも claim もない場合も、同じ条件で本文に目印を足し、ラベルを付けてよい。
4. 本文に、落ちたテスト 1 件につき 1 行の目印を書く。

   ```text
   <!-- agent-runner-failed-test: poc/function-tick-cost/entity-cost.servers.test.ts > splits per-entity function tick costs in BDS -->
   ```

   - Vitest の `FAIL` 行の「ファイルのパス > テスト名」をそのまま使い、行頭から単独の行に書く
   - ファイルのパスだけにすると、そのファイルのすべてのテストに一致する。ファイル全体が落ちるときだけ使う（シナリオやプレイテストのファイルは、1 件の失敗でほかの ID の失敗まで同じ Issue に集まる）
5. 担当の Issue は、この Issue を `Depends on:` に書いて `status:blocked` にする。

管理プログラムは、全件の失敗をこの目印と照合し、同じテストの Issue があれば復旧 Issue として使う。別の復旧 Issue が先に閉じた場合は、目印のある開いた Issue にコメントで知らせる（[agent-runner.md](agent-runner.md#ci-の待ちとマージ)）。知らせを受けた Issue の担当者か PM は、main の先端で直っていることを確かめて閉じる。

### 3. PRを出してマージする

1. `gh pr create` で PR を出す。本文に `Closes #<番号>` を書く（テンプレートあり）。
2. **管理プログラムが起動した worker は、CI の完了を待たない**（#1345）。ローカルで確かめられる完了条件（`npm run check`、「[手元で流す実機テストの範囲](#手元で流す実機テストの範囲)」の実機テスト）を満たしたら push して PR を ready にし、進捗を Issue に書いて終了する。以下の CI の確認とマージは管理プログラムが行い、CI が失敗すれば失敗したジョブ名と URL を添えて worker を起動し直す（[agent-runner.md](agent-runner.md#ci-の待ちとマージ)）。
   - 完了条件の「CI が通る」は、管理プログラムのマージの条件が確かめるものとして扱う。
   - CI の結果を見ないと満たせない完了条件（CI 上の実測など）がある Issue だけ、PR を draft のままにし、理由と CI の完了後に確かめる手順を Issue に書いて終了する。CI の完了後に再び起動される。作業ブランチの手動実行（`gh workflow run <workflow> --ref <ブランチ>`）の結果が要る場合も同じで、head を push してから実行し、完了を待たずに終了する（#1394）。
3. 管理プログラムを使わない場合は、CI の `check` と、実機テストの選択・結果を集約する `servers / result` が通るのを待つ。待つときは `tools/wait-pr-ci.sh <PR番号>` を使う（push 直後に実行が未登録のことがあるため、#28）。失敗したら直す。
   - head に対する `pull_request` の CI と、空でない成功済みチェックが必要。手動の `workflow_dispatch` の成功はマージの条件にならない。CI が登録されない場合は Actions を確認し、担当 worker または所有者が必要に応じて PR を閉じて開き直してから、再び待つ。管理プログラムは、15分以上未登録の ready PR の CI を2回まで起こし直し、それでも登録されなければ Issue と PM 巡回で報告する（[agent-runner.md](agent-runner.md#ci-の待ちとマージ)）。
4. マージの条件：
   - CI が通っている
   - Issue の完了条件を満たしている
   - 必要な人の判断が該当する Issue に記録されている
5. **条件を満たせば、エージェントが自分でマージしてよい**（2026-11-15 に所有者が許可）。管理プログラムが起動した worker はマージせず、管理プログラムに任せる。作業中に判断が必要になった場合は、下記の手順で判断を待つ。
   - マージの方式は通常のマージコミット（`gh pr merge <番号> --merge`）。スカッシュは積み上げた PR で衝突を起こすため使わない。
   - マージ待ちの PR に依存する作業は、その PR のブランチから派生させ、PR の base をそのブランチにする（積み上げ）。
   - `tools/merge-pr.sh <PR番号>` は main 宛て PR の CI を待ち、マージ後に直接の後続 PR を main に切り替えてから元ブランチを削除する。途中で失敗した場合は状態を確認し、以下を手動で続ける。
   - 積み上げた PR をマージする手順：
     1. 下の PR を `--delete-branch` を付けずにマージする（**base のブランチを先に消すと、上に積んだ PR が自動でクローズされる**）
     2. 上の PR の base を main に切り替える（`gh pr edit <番号> --base main`）。base が main 以外のままマージすると `Closes #番号` で Issue が閉じない
     3. 下の PR のブランチを削除する（`git push origin --delete <ブランチ>`）
     4. 上の PR の CI が通っていることを `tools/wait-pr-ci.sh` で確かめてマージする（base を変えたり main を取り込んだりした後は、CI をもう一度待つ）
6. マージ後、worktree を片付ける（`git worktree remove`）。管理プログラムの worktree は管理プログラムが片付ける。

### 4. 中断する

管理プログラムが起動した worker は、途中で終了するとき `status:paused` を付けず、claim も変更しない。進捗と再開手順を Issue に書き、可能な変更を push する。管理プログラムは次の巡回で同じ worktree から再実行し、起動回数を数える。依存や人の判断待ちは別途 `status:blocked` または `needs-approval` にする。

claim があり、worker が `status:blocked` にした Issue に限り、PM は本文の `Depends on:` の行を付け替え、理由が解消した `Blocked:` の行を外してよい。変更の根拠をその Issue にコメントする。再開の判定は管理プログラムが行う。

管理プログラムを使わない場合：

1. 作業中のブランチを push する。
2. Issue に再開手順をコメントする（どこまで済んだか、次に何をするか、気をつけること）。
3. ラベルを `status:paused` にする。`claim:` は取り消したと明記する。

## CI の時間予算と実行範囲

時間はワークフロー開始から完了までの目標。GitHub が開始前に待たせる時間は別に見る。実機ジョブは 20 分で打ち切る。

| トリガー | 予算 | 実行範囲 |
| --- | --- | --- |
| PR | 15 分 | `npm run check` と、変更したシナリオ・PoC・実機テストのファイル自身、製品や共有のコードを変えたときのスモーク 1 ジョブ（準備込み 5 分以内）。main を取り込んだだけの更新は `check` だけ（下記） |
| PR（全件。同時に 2 件まで） | 30 分（[順番待ち](#全件の順番待ち)を除く） | サーバーの版か検証基盤（`measurementBasis`。下記）を変えたとき、`ci:full` ラベルを付けたとき、差分を取得できなかったとき。隔離中を除く全実機テスト |
| main への push | 10 分 | `npm run check` だけ |
| main の定期（3 時間ごと。cron が遅れたら管理プログラムが補う。下記） | 90 分 | `npm run check` と、計測専用の PoC（下記）と隔離中を除く全実機テスト。前回成功した全件から Markdown 以外の変更がなければ実機テストを省く。シナリオの BE の照合と代表マップの通しは、[使い回しの検証モード](runtime-architecture.md#使い回しの検証モード1517)で流す |
| 手動実行 | 90 分 | `npm run check` と、計測専用の PoC を含み隔離中を除く全実機テスト。`-f periodic=true` を付けると定期と同じ範囲 |
| 夜間（毎日 03:23 JST） | 90 分 | 手動実行と同じ範囲（検証モードなし）に加え、隔離中のテストを専用ジョブで実行。定期の 18 時台（UTC）の回を兼ねる |

**cron は予定の時刻に始まらない。** 夜間の cron 30 回の開始の遅れは 1.3〜20.8 時間（中央値 7.3 時間）で、3 時間ごとの cron は入れてから 5 時間 46 分の間に 1 回も始まらなかった（[実測](findings/20-実機-CI-の計時-108/1445-schedule-start-delay.md)、#1445）。そのため、最後の全件の開始から 3 時間以上たち、Markdown 以外の変更が main にあれば、管理プログラムが定期と同じ範囲の全件を `workflow_dispatch` で起動する（[agent-runner.md](agent-runner.md#ci-の待ちとマージ)）。遅れて始まった cron の実行もそのまま使う。以下の「定期の全件」は、この起動分も含む。

実機テストの全件は PR ごとではなく main の定期実行で流す（#1343、2026-12-24 の所有者の方針）。実機テストでしか出ない失敗が main に入ることは許容し、定期の全件が落ちたら優先して直す（下記「[base の CI 失敗を見つけたら](#base-の-ci-失敗を見つけたら)」）。**所有者に渡す一式（`npm run handoff:worlds`）や配布物は、全件に成功したコミットから作る。** 次のコマンドが、定期・夜間と、手動・管理プログラムの起動を合わせた中で最新の成功を「開始時刻 `headSha` URL」の形で返す。その `headSha` を checkout して作り、渡すときに実行の URL を添える。まだ全件を通っていないコミットから作る必要があれば、先に `gh workflow run ci.yml --ref main` で全件を流して成功を確かめる。

```sh
for event in schedule workflow_dispatch; do
  gh run list --workflow ci.yml --branch main --event "$event" --status success --limit 1 \
    --json createdAt,headSha,url --jq '.[] | "\(.createdAt) \(.headSha) \(.url)"'
done | sort | tail -n 1
```

PR で全件を確かめたいとき（ランタイムの中核の書き直し、定期の全件で落ちたテストの修正など）は `ci:full` ラベルを付ける。ラベルだけでは CI は始まらないので、付けた後に push するか、`gh run rerun <run ID>` で全ジョブを再実行する（ラベルは再実行のたびに読み直す）。付いている間も、全件に成功した head へ main を取り込んだだけの更新では実機テストを省く（#1688）。スモークだけの成功の後にラベルを付けた PR では、全件を 1 回流すまで省かない。定期の全件が成功した後の変更を数えるため、前回の全件が失敗していれば、変更がなくても次の定期の cron で全件を流し直す（管理プログラムは、変更がなければ起動しない）。

main の CI は、push・定期・手動のどれも、後続の実行があっても実行中には取り消さない（#1330、#1343、#1445）。main の手動実行と管理プログラムの起動は定期と同じグループに入れ、全件を同時に 2 つ流さない。GitHub Actions の `concurrency` は同じグループに実行中 1 件と待機中 1 件までしか持たないため、待機中の古い実行は新しい実行に置き換わって `cancelled` になる。管理プログラムはより新しい push の実行がある `cancelled` を飛ばして前の完了結果で判定し（`latestBaseRun`）、置き換えた実行がなければ `cancelled` を失敗として扱う。PR と main 以外のブランチの手動実行は、新しい実行が古い実行を取り消す。

PR の CI に成功した head へ main を取り込んだだけの更新では、実機テストを省く（#1330）。管理プログラムは main に Markdown 以外の変更が入るたびに PR へ main を取り込ませ、CI を待ち直す（[agent-runner.md](agent-runner.md)、#807）。#807 で main を壊したのは `check` だったため、取り込み後の head では `check` を必ず流し、次をすべて満たすときに実機テストを省く。確かめられないときは通常どおり選ぶ。

- head が親 2 つのマージコミットで、PR の base が main、第 2 親が main の履歴にある
- head のツリーが、両親の自動マージ（`git merge-tree --write-tree`）の結果と一致する。衝突の解消や追加の編集が混ざっていれば省かない
- 第 1 親を head とする `pull_request` の CI の最新の実行が成功している。`ci:full` の PR では、その実行に「全件に成功した印」（`servers / result` の step）も要る。この規則で実機テストを省いた実行の成功も、その第 1 親が検証済みなので認める

判定は「実機テストの選択」ジョブ（`tools/server-test-plan.ts` の `mergeOnlyUpdate`）が行い、省いた理由と検証済みの親の SHA・CI の実行をログと summary に出す。省いた実行でも `servers / result` は成功し、`tools/wait-pr-ci.sh` と管理プログラムのマージ条件を通る。判定のため、このジョブは履歴を全部取得する（ファイルの中身は必要なときだけ取る `blob:none`）。

利用者向けの変換の経路を Windows・macOS で通す `Converter OS`（`converter-os.yml`、#929）は、対象のパスを変えた PR では `windows-latest` だけを流し、`macos-latest` は対象のパスを変えた main への push、夜間（毎日 03:47 JST）、手動実行で流す。macOS ランナーの割り当て待ちで PR が最長 485 分止まったため（#1293）。macOS だけで壊れる変更は、マージ後に main・夜間の実行で見つけて直す。main・夜間の失敗は、管理プログラムが再実行し、直らなければ Issue にする（下記「base の CI 失敗を見つけたら」、#1296）。

PR の実機テストはマージ結果と base SHA の差分から `tools/server-test-plan.ts` が選ぶ。

- `scenarios/` のシナリオまたは正解 JSON の変更では、変更された ID の現存するシナリオを両エディションで検証する。BE 未実行の指定はそのまま扱う。
- スモークのシナリオで、Java の照合（`java matches the golden data`）は次のときだけ流し、ほかは skip として報告に残す（#1331）。選んだシナリオの BE の照合は減らさない。
  - そのシナリオの定義か正解 JSON の変更（変わった ID だけ）と、固定版の正解データがないシナリオ（CI で失敗させる）
  - サーバーの版と検証基盤の変更（下の計測専用の PoC と同じ `measurementBasis`）、依存の版（`package.json`・`package-lock.json`）とテストの実行設定
  - Java 側の実行・観測が使う製品のコードの変更。一覧は `tools/server-test-plan.ts` の `JAVA_SCENARIO_SOURCES` で、`packages/bridge/src/scenario/java-golden.ts`（Java の照合の本体）と `tools/setup-servers.ts` から import をたどった範囲（`tools/import-trace.ts`）。`tools/server-test-plan.test.ts` が一覧とたどった結果の一致を確かめ、Java 側が新しい製品のコードを使うと落ちる。Java 側の処理は `run-java.ts` に置き、変換や BE の処理を混ぜない
  - 差分を取得できなかったとき。`ci:full` の PR、定期、夜間、手動実行は Java の照合も全件流す
  - 省く ID は計画ジョブが `skipJava` として出し、実機ジョブに `JE2BE_SCENARIO_SKIP_JAVA` で渡す。指定がなければ流す
- テストがある `poc/<名前>/` の変更では、グループをまたいで同じディレクトリの実機テストを選ぶ。
- `docs/` 配下とルートの Markdown だけなら実機テストを省略する。`docs/compatibility.jsonl` など Markdown 以外のファイルは実機テストが読むことがあるため、共有のパスとして扱う。
- `packages/` の実機テスト（`*.servers.test.ts`）の変更では、そのファイルを流す。`scenarios.servers.test.ts` と `playtest.servers.test.ts` の変更では、その ID をすべて流す。
- 製品のコード、`tools/` など、上のどれにも対応づけられない変更ではスモークを流す（#1343）。一覧は `tools/server-test-plan.ts` の `SMOKE` で、変換の CLI、代表マップの小さな通し、BDS でのランタイムの起動・保存と再起動、シナリオ 3 件、ボタン操作 1 件。見積もりが準備込みで 5 分以内であることを `tools/server-test-plan.test.ts` が確かめる。手元でどこまで流すかは「[手元で流す実機テストの範囲](#手元で流す実機テストの範囲)」に従う。
- サーバーの版と検証基盤（下の計測専用の PoC の `measurementBasis`）、PoC 間で共有する `poc/` のファイルの変更と、差分を取得できなかった場合は、計測専用の PoC を含み隔離中を除く全実機テストを選ぶ。

計測専用の PoC は、Java 版・BDS そのものの挙動や負荷を測り、製品のコード（core・converter・runtime-host）を動かさない実機テスト（#1215）。製品の変更では結果が変わらないため、次のときだけ選ぶ。

- 同じ `poc/<名前>/`、または PoC 間で共有する `poc/` のファイルの変更
- サーバーの版と検証基盤の変更（`tools/servers.json`、`packages/bridge/`、`packages/bridge-pack/`、`tools/server-test-*`、`packages/converter/src/bedrock-target.ts`、`.github/workflows/ci.yml`。テストのファイル `*.test.ts` 自身は除く）
- 夜間と手動実行、差分を取得できなかったとき

一覧は `tools/server-test-groups.ts` の `MEASUREMENT_TESTS`。載せていない PoC は通常の全件に入る。`tools/server-test-plan.test.ts` が、載せたテストと、そこから参照する `probe.ts` などが製品のコードを使わないことを確かめる。例外は、core の NBT の補助でワールドを組み立てるだけの `poc/repeat-density` と `poc/repeat-performance`。PoC の `probe.ts` が製品のコードを束ねる場合（`poc/state-commit-cost` など）は製品の回帰を見ているので、一覧に入れない。

実機ファイルのグループは `tools/server-test-groups.ts` が割り当て、`tools/server-test-plan.ts` が `tools/server-test-durations.json` の見積もりで独立したランナーに分ける。

- 割り当ての単位は、正解データのシナリオ（`JE2BE_SCENARIO_IDS`）とボタン操作の検証（`playtest.servers.test.ts`、`JE2BE_PLAYTEST_IDS`）が ID 1 件、ほかはファイル 1 本。秒数は、ID が `ids`、ファイルが `files`、未登録のファイルが `defaultSeconds`（60 秒）を使う。Java の照合を省いたシナリオは、その ID の `javaSeconds` を引いて割り当てる。未登録の ID は平均の `idSeconds` と `scenarioJavaSeconds` を使う。ランナーの速さの差は見積もりに入らず、ジョブごとの実測は見積もりから約 0.74〜1.21 倍ずれる（[実測](findings/20-実機-CI-の計時-108/1226-id-and-runner-variance.md)、#1226）。
- 種類を分けずに、長いものから見積もり合計が最小の `mixed-*` ジョブへ入れる。種類ごとに分けると端数が偏り、最長のジョブが延びる。同じ見積もりではパスと ID の順にし、計画を再現できるようにする。目標秒数以上のファイルと、`solo: true` を付けたファイルは単独ジョブにする。
- 版別文法だけは専用のアーカイブのキャッシュを使うため、`grammar-*` ジョブに分ける。
- 定期と夜間、管理プログラムが起動した全件は `max-parallel` 12（`scheduledParallel`）で順に流し、同時実行枠 20 の残りを PR の `check` に空ける。
- 1 ジョブの目標は `targetSeconds`（300 秒）。通常の実機ジョブが 19 本（`maxServerJobs`。GitHub Actions の同時実行枠 20 から `check` の 1 本を引いた数）を超えるときは、19 本に収まるまで目標を引き上げる（#958）。引き上げは 780 秒（`maxTargetSeconds`）までで、それでも収まらない量はジョブの本数を増やす（#1343）。隔離中のテストは同じ方式で別枠に分け、19 本には数えない。
- 上限は、移した後の制約から決めた（#1343）。`tools/server-test-plan.test.ts` が、定期の全件と、計測専用の PoC も加えた全件の両方で次を確かめる。シナリオを足しても PR の `check` が落ちにくいよう、ジョブの本数には上限を置かない。

  | 上限 | 値 | 根拠 |
  | --- | --- | --- |
  | 実行全体の見積もり（12 本ずつ、準備 60 秒込み） | 90 分 | 定期の間隔 3 時間（管理プログラムが起動する間隔の下限も同じ）の半分。残りを失敗ジョブの再実行 1 回と、ほかの実行とのランナーの取り合いに空ける |
  | 1 ジョブの見積もり × 1.21 ＋ 準備 60 秒 | 20 分 | ジョブの打ち切り。1.21 は見積もりからのずれの実測の最大（#1226） |

  落ちたら所要時間表を更新し、それでも超えるなら、長いテストのファイルの分割か、間隔・並列数の見直しを Issue で相談する。

表は `source` に記録した CI の Vitest の実測（複数の実行の中央値）。各ジョブ内では同じサーバーディレクトリを使うため直列に実行し、各シナリオは新しいワールドで起動する。

### 全件の順番待ち

全件を同時に流す PR は 2 件まで（#1689）。1 件の全件が実機ジョブ 19 本前後を使い、重なると `check` まで待たされるため。`ci:full` の PR のほか、サーバーの版や検証基盤を変えた PR など、全件を流す PR すべてが対象。main の定期・夜間・手動の全件は数えない。

- 全件を流す PR の CI は、`check` を流し、実機テストは「全件の順番待ち」ジョブの失敗で止まる。待つ間はランナーを使わない。このジョブだけの失敗は順番待ちで、直すものはない。
- 管理プログラムが、待ち始めた順に空きを割り当て、実行を続きから始める（[agent-runner.md](agent-runner.md#全件の順番)）。worker は何もしなくてよい。push し直すと、新しい head で並び直す。
- `ci:full` の PR は、このジョブが成功していなければマージされない。CI が始まった後にラベルを付けた ready の PR も、管理プログラムが全件を始める。
- `tools/wait-pr-ci.sh` と `tools/merge-pr.sh` は、順番待ちを失敗として返す。

管理プログラムを止めているときは、実行の完了後に手で順番を渡す。`<試行>` は次の試行の番号（1 回目の後なら 2）。ほかに全件を流している PR が 2 件ないことを先に確かめる。

```sh
gh api repos/tapu18/silkport/statuses/<head の SHA> -f state=success -f context='ci:full turn' -f description='run <run ID> attempt <試行>'
gh run rerun <run ID> --failed
```

### 起動方式と 10 倍時の見積もり

一つのサーバー起動にまとめて座標範囲を片付ける方式は、起動時間を省ける。現在の形式ではスコアボード、storage、関数タグ、予約済み関数などがワールド全体に残るため、座標範囲の片付けだけでは前後の結果を独立にできない。変換シナリオは変換途中の Java 保存データと独立した BE ワールドも必要とする。サーバーを共有する方式には実行できる操作の制約とリセット検証が必要になるため、今回は独立したワールドを維持してジョブを並列化する。

分割前の実機ジョブは 9 本だった。bridge 41 ファイルをまとめたジョブは [2026-11-29 の main push CI](https://github.com/tapu18/silkport/actions/runs/46242089036) と [2026-11-30 の夜間 CI](https://github.com/tapu18/silkport/actions/runs/46329082920) の両方で 20 分の上限に達した。夜間 CI で完了した実機ジョブの最長は版別文法の 6 分 23 秒だった。

分割後の [PR #478 の全件 CI](https://github.com/tapu18/silkport/actions/runs/46436663454) では、bridge 41 ファイルが 4 ジョブ（12、12、12、5 ファイル）に分かれ、シナリオ 4、版別文法 1、PoC など 3 を含む実機ジョブ 12 本がすべて成功した。最長は版別文法の 7 分 28 秒、bridge の最長は 6 分 35 秒だった。所要時間はジョブの開始から完了までを集計した。

テストが増えると、ジョブの本数ではなく 1 本あたりの時間が延びる。`servers / result` は現在の実行 attempt の全実機ジョブを GitHub API から取得し、ジョブごとの所要時間とランナー待ち、全体の経過時間（最初のジョブの登録から最後の完了まで）を summary に表示する。次のどれかに当たると Actions の警告を出す（警告自体では CI を失敗させない）。

| 対象 | 目安 |
| --- | --- |
| 最長のジョブ（準備・成果物の保存を含む） | 720 秒（定期・夜間は 1,080 秒） |
| ランナー待ち（定期・夜間は対象外） | 60 秒 |
| 全体の経過時間（定期・夜間は対象外） | 780 秒 |

同時実行枠は並行するほかの PR や main の CI と共有するため、19 本でもほかの実行と重なれば待つ。失敗ジョブだけの再実行では、引き継いだジョブを待ち時間と経過時間に含めない。20 分の打ち切りは維持する。

負荷が増えたら、成功した main の定期の全件 CI の run ID を 3 件ほど渡して `node tools/update-server-test-durations.ts <run ID>...` を実行し、表の `files`・`ids`・`idSeconds`・`scenarioJavaSeconds`・`source` を更新する。計測専用の PoC は定期の全件では動かないため、渡した実行に実測がなければ今の値を残す。測り直すときは夜間の実行の run ID も渡す。定期の全件でまだ動いていない新しい実機ファイルがあると、スクリプトは実測がないとして止まる。その場合は、`ci:full` ラベルや検証基盤の変更で全件（Java の照合を含む）を流して成功した PR の run ID を加える。表にない実機ファイルがあると「実機テストの選択」ジョブが注釈で知らせる。未登録ファイルも実行されるため、表の追加をテスト追加の前提にはしない。

### 手元で流す実機テストの範囲

実サーバーテストは同じマシンで 1 組ずつしか動かない（[agent-runner.md](agent-runner.md#worker-の並列実行)）。1 つの worker が広い範囲を流すと、ほかの worker は順番待ちで起動の時間を使い切る（#1505・#1507 は 7,200 秒で時間切れ、#1553）。同じ全件を、CI は 12 本以上の並列で 30 分以内に流す。

| 確かめたいこと | 流す場所 |
| --- | --- |
| 足した・変えた実機テスト（新しいテストの 3 回も） | 手元 |
| 変更が直接触る数ファイル・数シナリオ | 手元。1 回の実行の見積もりが 10 分まで |
| それより広い範囲（パッケージの全件、シナリオの全件、ランタイム全体に効く変更の退行） | PR の `ci:full` |

- `ci:full` は `gh pr edit <PR番号> --add-label ci:full` で付け、その後に push する。先に push したときの始め方は、上の「CI の時間予算と実行範囲」にある。
- 管理プログラムが起動した worker は、`ci:full` の結果も待たない。手元の範囲が通れば、Issue の完了条件に「全件が通る」とあっても PR を ready にして終了する。CI の確認とマージは管理プログラムが行い、失敗すれば worker を起動し直す。
- 手元の 1 回の実行の見積もりが 10 分を超えると、`vitest.servers.config.ts` が開始時に `ci:full` を案内する（`tools/local-server-scope.ts`）。見積もりは `tools/server-test-durations.json` による。止めはしない。テスト名（`-t`）で絞った実行と、CI ではできない正解データの記録（`JE2BE_RECORD=1`）では出さない。
- 10 分に収めるために、広い範囲を何回にも分けて流さない。

### 揺れる実機テスト

- CI では失敗したテストケースを Vitest が 1 回再試行する。再試行後も失敗すればジョブは失敗する。再試行で通った場合は、失敗した試行のエラー（メッセージ・差分の先頭と発生箇所）を添えてログに警告を出し、GitHub Actions の注釈（`Vitest retry passed`）も出す。Vitest の default レポーターは再試行で通ったケースの初回のエラーを表示しないため、原因はこの警告か成果物で調べる。再試行したケースのファイル、テスト名、回数、最終結果、失敗した試行のエラー（`errors`）をジョブの `server-logs-*` 成果物に `test-retries.jsonl` として保存する（`packages/bridge/src/vitest-retry-reporter.ts`）。起動準備、ファイル読み込み、フックなどケース外の失敗はジョブのログで調べる。
- Java サーバーの起動に失敗すると、その起動のログを `servers/java-start-failure-<日時>-<pid>.log` に残す。後続の起動では上書きされず、同じ成果物に入る。ファイル名はジョブのログのエラー文に出る。起動待ちの時間切れでは、止まった場所を調べられるよう末尾に JVM のスレッドダンプが付く（#860）。
- Vitest の時間切れはテスト関数を止めない。打ち切られたテストのサーバーが `.je2be.lock` を持ったまま残らないよう、実機テストの setupFiles（`packages/bridge/src/vitest-server-cleanup.ts`）が、失敗したテストで起動して止まっていない `JavaServer` / `BedrockServer` を強制終了し、ロックを回収する（#716）。`beforeAll` などファイル単位で起動したものはファイルの終了時に回収する。成功したテストのサーバーは回収しないため、テストは従来どおり `finally` などで停止する。
- 同じケースの失敗と成功が確認できたら、実行 URL とログの根拠、再現手順を Issue に記録して調べる。調査中に隔離する場合は `tools/server-test-quarantine.json` の `files` にファイルパス、`scenarios` にシナリオ ID、または `playtests` にプレイテスト（`playtest.servers.test.ts`）のシナリオ ID をキーとして登録し（`scenarios` と `playtests` は同じ ID でも別々に効く）、値を追跡 Issue 番号にする。隔離分は夜間の `quarantine-*` ジョブに入り、失敗は通常ジョブの判定から分かれる。通常の実行で安定することを確かめたら登録を外す。
- **隔離する目安：変更と関係のない PR を 2 回落としたテストは、原因の調査を待たずに隔離する。** 見つけた worker は、作業中の PR に混ぜず、自分で隔離の PR も出さず、「[隔離の Issue](#隔離の-issue)」を起票する。再実行は worker の起動か管理プログラムの巡回を 1 回ずつ使い、隔離しないまま待つと、ほかの PR が起動回数の上限で止まる（#1278 では 47 時間で 14 ジョブが同じ 2 本で落ちた）。
- **どのテストが何回落としたかは `npm run flaky` で数える。** 再実行で通った CI と失敗で終わった CI について、1 回目の attempt（[全件の順番待ち](#全件の順番待ち)で終わっていれば、次の attempt も）の失敗ジョブのログから落ちたテストを取り出し、件数・PR の数・最初と最後の日時・実行 URL を表にする（読み取りだけ。既定は直近 3 日、`npm run flaky -- --since 2026-12-20T15:30Z` や `--since 7`（日数）で変える。#1279）。
  - 追跡の欄は、隔離に登録済みなら `隔離 #番号`、題にテストのファイル名（シナリオは ID）を含む開いた Issue があれば `Issue #番号` を出す。`追跡なし` で「うち再実行で通過」が 1 件以上あれば、閉じた Issue も `gh issue list --state all --search` で探す。最後の日時が修正のマージより後なら起票するか再び開き、PR を 2 回落としていれば上の目安で隔離する。
  - 「うち再実行で通過」が 0 件の行は、その PR の変更による失敗を含む。実行 URL のログで見分ける。
  - Vitest の再試行で通ったケースは数えない（`test-retries.jsonl` を見る）。
- **隔離の解除は、追跡 Issue の完了条件にする。** 原因を直した PR で登録を外し、その PR の CI で通ることを確かめる（登録の変更は検証基盤の変更なので全件が流れる）。新しい実機テストと同じく、手元で 3 回流してから外す。隔離中も夜間の `quarantine-*` ジョブで動き続けるので、その結果も解除の根拠に使える。

#### 隔離の Issue

隔離の登録は、追跡 Issue とは別の、登録だけを行う Issue にする（#1554）。管理プログラムが自動マージするのは、自分が claim した Issue のブランチから出て、その Issue を `Closes` で閉じる PR だけ。追跡 Issue を `Refs` で指すだけの PR はマージする役がおらず、#1541 は CI の成功後 5 時間残った。

見つけた worker（`npm run flaky` で見つけた PM も同じ）は次を行う。

1. 追跡 Issue を探し、なければ起票する。落とした 2 回の実行 URL をコメントし、完了条件に「隔離の登録を外す」を足す。追跡 Issue の状態ラベルと claim は変えない。
2. 開いている隔離の Issue と PR を `gh issue list --search "隔離"`・`gh pr list --search "隔離"` で探す。同じテストのものがあれば起票しない。
3. 題を `隔離: <テストのファイル名か ID>（#<追跡 Issue>）` にして起票し、`status:ready`・`priority:high`・`type:infra` とマイルストーン `横断: テスト・構成・配布` を自分で付ける。付けてよいのは、2 回の実行 URL が本文にある場合に限る。本文には次を書く。
   - 登録する欄（`files`・`scenarios`・`playtests`）とキー、値にする追跡 Issue の番号、2 回の実行 URL
   - 完了条件：登録が `tools/server-test-quarantine.json` にあり、`npm run check` が通る
   - 境界：原因の調査と隔離の解除は追跡 Issue で行う
4. 担当の PR は、失敗したジョブの再実行か、隔離のマージ後の main の取り込みで進める。

隔離の Issue を担当する worker は、登録だけの PR を出す。本文は `Closes #<隔離の Issue>` と `Refs #<追跡 Issue>` にし、追跡 Issue に `Closes` を書かない。登録の値も、マージで閉じる隔離の Issue ではなく追跡 Issue の番号にする。追跡 Issue の修正が先に main に入っていれば、PR を出さず、理由をコメントして隔離の Issue を閉じる。

CI が通れば管理プログラムがマージし、隔離の Issue だけが閉じる。追跡 Issue は開いたまま残り、状態ラベルを戻す操作は要らない。

### 定期実行の確認と手動代替

3 時間ごとの全件は、cron が始まらなければ管理プログラムが補う（自動マージが有効で、動いている間だけ）。隔離中のテストと計測専用の PoC は補う起動に入らないので、夜間の CI と週次の Version canary の実行履歴を確認し、予定の実行が見当たらなければ次を main で実行する。cron は数時間遅れるため、夜間は予定から 1 日たつまで待つ。隔離の登録がない場合、隔離ジョブは生成されない。手動実行は人が確認して起動する運用であり、自動再試行ではない。

```sh
gh workflow run ci.yml --ref main -f include_quarantine=true
gh workflow run version-canary.yml --ref main
gh run list --workflow ci.yml --branch main --event schedule --limit 10
gh run list --workflow ci.yml --branch main --event workflow_dispatch --limit 10
gh run list --workflow version-canary.yml --limit 10
```

実行の完了と結果を Actions で確認する。CI の `servers / result` は隔離ジョブの失敗を含まないため、`quarantine-*` のログも個別に確認する。canary は下記の artifact を確認し、必要な版上げは別 Issue で追跡する。

### base の CI 失敗を見つけたら

管理プログラムは、main の push CI（`check`）、全件（定期・夜間と、main の手動・管理プログラムの起動）、`Converter OS`（push と夜間）を見る。扱いは違う（#1343、#1296。詳しくは [agent-runner.md](agent-runner.md)）。どれも失敗ジョブを 1 回再実行し、再実行後も失敗すれば復旧 Issue を作る。

| 失敗 | 自動マージ | 復旧 Issue の題 |
| --- | --- | --- |
| push の `check` | 止める。復旧の PR だけを通す | `agent-runner base CI run <run ID>` |
| 全件（`quarantine-*` 以外） | 止めない | `agent-runner full CI run <run ID>: <落ちたテスト>` |
| `Converter OS`（`converter-os.yml`） | 止めない | `agent-runner Converter OS run <run ID>`。ランナー未割り当ては試行 5 回まで再実行し、別の題にする（[agent-runner.md](agent-runner.md#converter-os-の監視)） |

全件の復旧 Issue は `priority:high` で、落ちたテスト名と、最後に成功した全件からのコミットの範囲を載せる。同じテストの失敗が続く間は、開いている Issue へコメントで追記し、新しく落ちたテストの分だけ Issue を作る。直す PR には `ci:full` を付けるか、落ちたテストを手元で流して確かめる。

`Converter OS` の修正は、PR のチェックが Windows だけなので、`gh workflow run converter-os.yml --ref <ブランチ>` で macOS も流して確かめる。

worker が失敗を見つけたら、まず `gh issue list --search "<run ID> in:title"` で開いた Issue を探し、あればそこへ実測を書き足す。なければ起票してよいが、**題に run ID を含める**。管理プログラムは題に run ID を含む開いた Issue を復旧 Issue として再利用するため、二重起票にならない（#797 と #799、#807）。本文だけに run ID を書いた Issue は再利用されない。main の実行ではなく PR の CI で見つけた場合は run ID がないので、「[main で毎回落ちるテストを PR の CI で見つけたら](#main-で毎回落ちるテストを-pr-の-ci-で見つけたら)」に従って目印を書く。

## 衝突を避けるために

- 実測は `docs/findings/` に新しいファイルを作る。`docs/design.md` の同じ節を複数の PR が同時に編集しないようにする。衝突したら、main を取り込んで解消してから push する。
- 実サーバーを使うテストは、worktree ごとの `servers/` を使う。ポートは空きから割り当てる（#2）。メモリのため同じマシンでは1組ずつ実行し、別の worktree のテストが動いていれば終了を待つ（#1146）。
- `tools/servers.json`（サーバーのバージョン）を上げる PR は、ほかの作業と分ける。

## 人へのエスカレーション

人の判断がチャットなど GitHub の外で示された場合は、受け取ったエージェントが該当する Issue にコメントとして記録する（日付と判断の内容）。ほかのエージェントはその記録を承認として扱う。

次の場合は作業を止め、判断の Issue に `needs-approval` を付ける。判断が出るまでその Issue には着手しない。

- 権利・ライセンス、外部への公開、費用（設定の上限を含む）
- 所有者の環境やアカウントを使うこと（例：所有者の Windows デスクトップとゲーム認証を使う #193）
- 製品の対象や目標を変えること（対象の版、対応 OS、到達点）
- 戻すのが高くつく設計（利用者が保存するデータの形式や、利用者に渡す生成物の形式など）

それ以外の判断は PM が根拠と推奨を Issue に書いて決め、必要なら `docs/design.md` に反映する。例えばコードの構成、Issue の切り方、管理プログラムの運用、版追加の設計の細部が該当する。worker は進め方・順序・構成など PM の範囲の問いを、判断材料とともに `needs-approval` を付けずに Issue にする。判断を待つ作業は本文に `Depends on: #番号` を書き、根拠と再開手順をコメントして `status:blocked` にする。PM は決定を[判断の受付](roles.md#判断の受付)のコメントで所有者に報告する。所有者は後から決定を覆せる。これまでの所有者の判断は変えない。

判断の Issue は、テンプレート「判断」（`.github/ISSUE_TEMPLATE/decision.yml`）の節（問い・選択肢・推奨）で書き、所有者がその Issue だけで選べるようにする。書き方は [roles.md の判断の Issue の書き方](roles.md#判断の-issue-の書き方)。所有者には[判断の受付](roles.md#判断の受付)の一覧で届く。調査・比較・PoC がまだ必要なら、着手可能な子 Issue に分ける。子の本文先頭に `親（判断）: #番号`、親の本文に `Depends on: #子` を書く。子の提案は `docs/proposals/<名前>.md` に「未承認の提案」と明記して置く。承認後に親の作業で `docs/design.md` を更新する。

判断が出たら、まず親の Issue にその内容を記録し（形は [roles.md の受け渡し](roles.md#受け渡し)）、`needs-approval` を外してから、必要な実装の Issue に進む。判断の受付では、PM 巡回が本文の「所有者の回答」欄にある未転記の回答と返信のない所有者のコメントの両方を読む。所有者の言葉にある判断だけを判断の Issue に記録し、記録後に `needs-approval` を外す。コメントで受けた回答には元のコメントに「記録しました → #番号」と返信し、`npm run decisions -- --update` で一覧を再生成する。意味が曖昧なら転記やラベル解除をせず、コメントで問い直し、回答欄は残す。回答欄以外の本文は自動更新で上書きされる。

## サーバー・API の版上げ

`Version canary` は毎週月曜に公式 BDS Linux 配布 API、Mojang の Java 安定版マニフェスト、npm の `@minecraft/*` beta、Chunker の最新リリース、GeyserMC/mappings の既定ブランチの最新 revision、候補の Java 版に対応する Fabric と Carpet の配布を照合する。Actions の `workflow_dispatch` でも起動できる。候補は BDS（`@minecraft/*` を含む）・Chunker・Java（Carpet を含む）の 3 つの軸に分け、軸ごとに使い捨て checkout でその軸だけを候補版に差し替え、ほかは固定版で試す（#1286）。1 つの軸が止まっても、ほかの軸の結果を読めるようにするため。main の固定版は更新しない。検証パックには BDS と同じ安定版系列の beta API を選び、npm の beta タグも記録する。変換済みワールドは製品が固定している安定版 API で候補 BDS に読み込ませ、npm の最新安定版も記録する。配布元が期待した形式を返さない場合は失敗として扱う。

検出のジョブが軸ごとの扱い（`status`）を決める。

| `status` | 意味 | 動かすもの |
| --- | --- | --- |
| `candidate` | 固定版と違う候補がある | 下の全段階 |
| `unchanged` | 固定版が最新 | なし（`servers=unchanged`） |
| `waiting` | 候補の Java の系列に固定中の Geyser の対応表がない（Java の軸だけ） | なし（`servers=waiting`）。対応表の準備で実機テストの大半が止まり、結果を読めないため。解消の追跡は版上げの Issue で行う |

動かす軸は `version-canary-axis.yml` が 1 つずつ順に処理する。実機テストは PR の CI と同じ `tools/server-test-plan.ts` で分割し（隔離中のものは除く）、同時に 8 ジョブまで動かす。Chunker の軸では、結果が変わらない計測専用の PoC を省く。シナリオの Java の照合はどの軸でも省く。Java が固定版の軸では結果が変わらず、Java の軸では正解データの版が必ずずれるためで、Java の軸は再記録の差分で見る。Java の再記録と台帳の再生成は Java の軸だけで行う。

Actions の `version-canary` artifact に全部の軸の結果をまとめる。

| ファイル | 内容 |
| --- | --- |
| `axes/<軸>/outcomes.txt` | 各段階の結果。`detect`（検出）、`api`（API の導入と `npm run check`）、`setup`（配布物と対応表）、`servers`（実機テスト）、`record`（Java の再記録）、`ledger`（台帳）。`cancelled` は時間の上限などで打ち切られ、結果がないことを示す。`setup` が失敗した軸の `servers` は `skipped` |
| `axes/<軸>/versions.json` | その軸で動かした構成（`candidate`）と、`status`・`reasons` |
| `axes/<軸>/failures.txt`・`servers.txt` | 落ちたテストの一覧と、分割した実機ジョブごとの結果 |
| `detected.json` | 全部の軸の候補。npm の beta タグ、`geyser`（固定 revision と最新 revision、使っている `blocks.nbt`・`items.json`・`sounds.json`・`particles.json`・`LICENSE` の SHA-256 の変化 `files.*.changed`・`usedFilesChanged`、候補版との系列のずれ `seriesMismatches`）、`carpet`（候補の Java 版への対応 `status`。`available` なら候補版に取り込み、`waiting` なら固定版を残して未対応のもの `missing` と Carpet の最新リリース `latestRelease` を記録する） |

ログは `version-canary-part-<軸>-*` の artifact に分かれる。`-prepare` の `api-*.log` は API と型、`setup.log` と `mappings.log` は配布物と ID 対応、`-<実機ジョブ名>` のログは文法・保存形式・実サーバーの失敗を調べる入口。`-record` の `record.log` と `scenarios.diff` は Java の再記録結果、`ledger/compatibility-diff.json` は ID と文法の台帳差分を示す。失敗はその軸の候補の版によるものか、既知の揺れかをログから個別に判断し、差分を自動的に正解とはしない。Chunker の軸の `api` は、`measured.chunkerSha256` の照合（下の手順 1）で失敗する。上書き表の計測し直しが必要なことを示す。軸どうしを組み合わせたときの失敗は canary では見つからず、版上げの PR の CI で確かめる。配布マップは CI に持ち込まず、台帳の頻度は未計数となる。検出に失敗した場合は Actions の検出ステップのログを見る。

定期実行が失敗するか打ち切られると、`report` ジョブが候補の版と各軸の結果を載せた Issue（題は `Version canary: 候補の検証が失敗（<候補の組>）`）を 1 件作る。同じ候補の組では、閉じた後も作り直さない。検出そのものの失敗は、同じ題の Issue が開いていないときに作る。手動実行と PR では Issue を作らず、同じ内容を summary に出す。

canary 関連の変更を含む PR では、候補のある軸ごとに API の導入と `npm run check`、サーバーと対応表の準備、代表実機テストを行い、候補版による失敗では PR を止めない。代表テストは `bridge.servers.test.ts`（Java と BDS、beta API）と `bundle.servers.test.ts`（安定版 API でのランタイムバンドルの読み込みとスコア命令）を実行する。`outcomes.txt` では再記録と台帳生成が `skipped` になる。同じ PR への追送は古い canary を取り消す。定期・手動実行はそれぞれ別のグループでフル検証を行う。

版を正式に上げる際は別の作業ブランチで次を行う。

1. artifact の候補と公式配布元を確認し、`tools/servers.json` の URL・ハッシュ・Java DataVersion と `packages/*/package.json` の `@minecraft/*` を更新する。BE は BDS と API を同時に上げ、必要なら各パックの manifest の API 版も合わせる。`npm install` で lockfile を更新する。
   変換器が出力に書く版（Script API 2種、`min_engine_version`、Chunker の形式）は `packages/converter/src/bedrock-target.ts` で上げる。`npm run check` の `tools/version-series.test.ts` が、これらと検証パックの `min_engine_version`、`chunker-block-mappings.ts` の `measured` を固定版と照合する。Chunker の形式は、BDS の系列か、固定した Chunker が出力できる最新の形式（`tools/servers.json` の `chunker.latestBedrockFormat`）の古い方にする。Chunker のリリースが BDS より遅れている間は、古い形式の地形を新しい BDS が正しく読むことを実サーバーテストで確かめる（#850、#995）。Chunker を上げるときは `latestBedrockFormat` も更新する。`measured` がずれたときは値だけを合わせず、#111 の手順でブロック状態を計測し直し、`chunker-block-overrides.json` と一緒に更新する（ずれたままでは上書き表が黙って使われない）。
   Java を上げるときは `tools/servers.json` の `carpet`（擬似プレイヤー検証用）も同じ版に上げる。候補は artifact の `detected.json` の `candidate.carpet` にある。`java.version` とずれると `tools/version-series.test.ts` が失敗する。`carpet.status` が `waiting` なら Java の版上げの PR はマージせず、Issue に Carpet の対応待ちと書いて `status:blocked` にする。修正版には専用の Carpet が出ないことがある（`26.1.1`・`26.1.2` 用のリリースはない。2026-12-14 に GitHub のリリース一覧で確認）。その場合の扱いは PM が決める。
2. `npm ci && npm run setup:servers && npm run setup:mappings && npm run docs:compatibility && npm run build:pack && npm run check && npm run test:servers` を実行する。`docs:compatibility` が書き換えた[要素ごとの表](compatibility/README.md)も確かめて同じ PR に入れる。新しい版に必要な JRE や対応表があれば、出典・版を確認して更新する。
3. `npm run scenarios:record` で Java の正解を再記録し、差分の意味を実機で確認する。`docs/compatibility-ledger.md` の手順で台帳を再生成し、差分と根拠を確認して反映する。配布マップを使う場合は同文書の非公開入力の扱いに従う。
4. API、ID、文法、保存形式の失敗をそれぞれ調査して修正し、実測と根拠を記録する。CI と関連する実機テストが通ることを確認して PR にする。

### Geyser 対応表の版上げ

ID とブロック状態の対応表は GeyserMC/mappings の固定 revision から作る（`packages/converter/src/geyser-source.ts`）。canary は revision を上げない。`npm run check` の `tools/version-series.test.ts` は、`GEYSER_SOURCE` の `javaVersion`・`bedrockVersion` と `tools/servers.json` の版の系列を比べ、ずれていれば失敗する。BDS や Java サーバーを上げてこのテストが落ちたら、次の手順で対応表も上げる。

系列の規則（#362）:

- BE: `1.A.B` の 10 の位までを系列とする（`1.26.66.1` → `1.26.60`）。npm の `@minecraft/server` の stable 版（2026-11-28 に `npm view @minecraft/server versions` で確認）は `1.26.60`・`1.26.61`…`1.26.66`、`1.21.100`…`1.21.102`、`1.21.111`…`1.21.114` のように、機能版が 10 の倍数、修正版が 1 の位だけ進み、修正版が次の 10 の位に届いた例はない。Geyser も機能版ごとに「Update mappings for Minecraft BE 26.60」の形で更新している。
- JE: 年番号の版 `YY.N[.P]` は `YY.N` を系列とする（`26.1`・`26.1.1`・`26.1.2` は同じ系列）。旧来の `1.X.Y` は 3 つ目まで別の系列とする（`1.21.4` と `1.21.5` はブロックが違う）。根拠は Mojang の版マニフェストの release の並び（`26.1`→`26.1.1`→`26.1.2`→`26.2`→`26.3`）。
- 修正版でブロック状態が変わらないことは確かめていない（推定）。JE はこれに加えて `setup:mappings` が JE のブロック報告の SHA-256（`java-blocks.json`）で止まる。BE の修正版は実サーバーテスト（`mappings.servers.test.ts` など）だけが頼り。

手順:

1. 新しい revision を選ぶ。GeyserMC/mappings の既定ブランチで、上げる版の「Update mappings for Minecraft BE/JE …」を含む最新のコミットを選ぶ。canary の artifact の `detected.json` の `geyser.latest` が候補で、`files.*.changed` が使っているファイルの変化を示す。使っているファイルが変わらないコミット（例：`6e7d6c5` は `map_decorations.json` の追加だけ）のために revision を上げる必要はない。
2. `geyser-source.ts` の `revision`・`javaVersion`・`bedrockVersion` と `sha256` を同時に更新する。`blocks.nbt`・`items.json`・`sounds.json`・`particles.json`・`LICENSE` は artifact の `latestSha256`、または `curl -sL https://raw.githubusercontent.com/GeyserMC/mappings/<revision>/<file> | sha256sum` の値を使う。JE を上げたときは `java-blocks.json` に、新しい Java サーバーで生成した `servers/reports-<版>/reports/blocks.json` の SHA-256 を入れる。`javaVersion`・`bedrockVersion` は、その revision が対応したと Geyser のコミットが示す版を書く（表の中には版がない）。
3. `npm run setup:mappings` で `servers/mappings/` を作り直し、`NOTICE.txt` の revision と `LICENSE.geyser.txt` を確認する。`LICENSE` が変わったら許諾の条件（MIT のままか、著作権表示）を読み、条件が変わったなら権利の判断として所有者に回す。`NOTICE.txt` の著作権の年は `geyser.ts` に書いてあるので、`LICENSE` に合わせて直す。`THIRD_PARTY_NOTICES.md` の revision と著作権表示も直す（revision は `tools/third-party-notices.test.ts` が照合する）。
4. `npm run check` と `npm run test:servers` を通す。状態の名前が変わったブロックは、`mappings.servers.test.ts` と台帳の差分で確かめる。
5. Geyser が追いつく前に BE だけを上げることはしない。系列のテストが落ちるので、その版上げの PR はマージせず、Issue に Geyser の対応待ちと書いて `status:blocked` にする。古い表のまま出力先を上げると、`setblock`・`fill`・`execute if block` の書き換えが古い状態の名前を出し得る。BDS の旧版が配布されなくなるなど、待てない事情があれば、BE 側の状態の名前の差を実機で確かめた結果を Issue に書き、PM がテストの扱いを決める。
