# AI 管理プログラム

`npm run agents` で GitHub Issue を巡回し、Codex・Claude Code・Antigravity CLI (`agy`) を起動する。既定では1件ずつで、`maxParallel` で並列にできる。既存の `docs/workflow.md` を使い、管理プログラムが着手権・実行上限・CI・マージを管理する。

## 起動

Linux / macOS / WSL、Node 24 以上、git、GitHub CLI (`gh`)、利用する AI の CLI が必要。`gh auth status` と、`codex login status`・`claude auth status`・`agy usage`（未認証なら対話の `agy` でログイン）で認証を確認する。GitHub の Issue 編集・PR 作成・push・マージができるアカウントを使う。`origin` はこのリポジトリを指すこと。

リポジトリのルートで実行する。

```sh
cp agent-runner.example.json agent-runner.json
# agent-runner.json を編集（対象マイルストーン等。例の `milestone` は段階1と横断の2つを拾う配列。1つなら文字列でもよい）
npm run agents -- --dry-run
npm run agents
```

`npm run agents` は監視プロセス（`tools/agent-runner/supervisor.ts`）から管理プログラムを起動する。自分のコードが base で変わると、管理プログラムは合間に入れ替わる（下記「コードの更新と入れ替わり」）。`--dry-run` は候補の読み取りのみ。Issue・PR・作業ディレクトリ・状態ファイルを作成せず、AI も起動しない。`--once` は1回だけ巡回する。最初の巡回は claim の記録で終わり、次の巡回で着手権を再確認してから AI を起動する。

```sh
npm run agents -- --once
npm run agents -- --config /path/to/config.json
```

Ctrl+C / SIGTERM で停止する。実行中の CLI とその子プロセスを止め、ロックを解除する。再起動すると、同じブランチ・worktree と GitHub の最新状態から再開する。AI の会話セッションには依存せず、毎回 Issue・変更・履歴・既存 PR を読み直させる。

## 設定

`agent-runner.json` は git 管理外。設定は起動時に読み、変更後は再起動する。未知のキーはエラーにする。

| キー | 既定値・意味 |
| --- | --- |
| `repo` | 必須。`owner/repository`。この checkout で `gh repo view` が選ぶリポジトリと一致する必要がある |
| `agent` | `codex`・`claude`・`agy`。既定 `codex` |
| `base` | `main`。worktree の起点と自動マージの対象 base |
| `milestone` | 省略時は全マイルストーン。文字列（例 `"段階1 1〜3時間規模のマップ"`）か文字列の配列（例 `["段階1 1〜3時間規模のマップ", "横断: テスト・構成・配布"]`）で指定し、含まれるマイルストーンの ready Issue のみ新規着手する。候補の順はマイルストーンをまたいで `priority:high` 優先・Issue 番号昇順で、配列の順は使わない。base CI の復旧 Issue は先頭のマイルストーンに作る。空文字・空配列・重複・文字列以外は起動前にエラー。`--dry-run` は対象マイルストーン一覧を表示する |
| `pollSeconds` | `60`。巡回終了から次の巡回までの秒数 |
| `maxParallel` | `1`。同時に動かす worker の上限。`1` では worker の終了を待ってから次の巡回に進む。下記「worker の並列実行」参照 |
| `timeoutSeconds` | `3600`。1回の AI 実行の上限秒数 |
| `maxAttempts` | `3`。Issue ごとの進捗のない AI 起動回数の上限。CI 修正も数える。push した起動と、CI の実行中に終えた起動は数えない |
| `maxTotalAttempts` | `10`。進捗の有無を問わない Issue ごとの AI 起動回数上限 |
| `maxRunsPerDay` | `12`。UTC の1日あたり AI 起動回数上限。日付が変われば再開 |
| `limitWaitSeconds` | `3600`。CLI が使用量の上限で失敗し、再開時刻を読み取れないときに待つ秒数。下記参照 |
| `autoMerge` | `true`。`false` なら PR 作成・修正まで進め、マージは手動 |
| `selfUpdate` | `true`。`false` なら自分のコードの更新を警告するだけで、入れ替わらない。下記「コードの更新と入れ替わり」参照 |
| `agentArgs` | `[]`。AI CLI に渡す追加引数の配列。シェルは介さない |
| `workerOverrides` | Issue のラベルごとの worker 設定。省略時は上書きなし。下記参照 |
| `manager` | PM 巡回の設定。省略すると無効。下記参照 |

## worker のモデルと CLI の使い分け

`workerOverrides` にラベルをキーとして `agent` と `agentArgs` を指定できる。省略した項目はトップレベルから継承し、引数配列は置換する（継承する引数も書き直す）。複数の設定ラベルが同じ Issue に付いている場合は起動せずエラーにする。設定は各起動時の Issue の最新ラベルで選び、PM には適用しない。具体的なモデルと費用上限は所有者が `agent-runner.json` に設定する。

使い分けのラベルは次の2つ。PM が Issue を `status:ready` にするときに付ける（基準は [roles.md の PM](roles.md#pm)）。ラベルがなければトップレベルの設定で起動する。

| ラベル | 付ける Issue | 設定の例 |
| --- | --- | --- |
| （なし） | 通常の実装・調査 | トップレベルの `agent` / `agentArgs` |
| `model:light` | 文書の修正、ラベルや設定の小さな変更、手順の決まった版の更新など、判断の少ないもの | 同じ CLI の軽いモデル |
| `model:strong` | 設計をまたぐ実装、原因のわからない不具合、前回の起動で終わらなかったもの | 強いモデル、または別の CLI（Claude など） |

```json
{
  "agent": "codex",
  "agentArgs": ["--approve-for-me", "-m", "通常のモデル"],
  "workerOverrides": {
    "model:light": { "agentArgs": ["--approve-for-me", "-m", "軽いモデル"] },
    "model:strong": { "agent": "claude", "agentArgs": ["--model", "強いモデル", "--permission-mode", "auto"] }
  }
}
```

Claude を worker や PM にするときは、`agentArgs` に `--permission-mode`（例 `auto`）か `--allowedTools` を入れる。非対話の `claude -p` はツールの承認を求められないため、ないと起動前にエラーにする。`agy` を指定するときは、`-p` / `--print` / `--prompt` / `--input-format` / `--output-format` は管理プログラムが制御するため `agentArgs` に入れない（入れると起動前にエラーにする）。モデルは `agy models` で確認した slug または表示名を `--model` で指定でき、codex の `-m` と Claude・`agy` の `--model` の値は起動前に検査する。

設定を変更したら管理プログラムを再起動する。起動時の CLI と実際の引数を状態ファイルと各起動ログに記録するため、引数に秘密情報を入れない。

### worker の並列実行

`maxParallel` を 2 以上にすると、worker の終了を待たずに巡回を続け、異なる Issue の worker をその数まで同時に動かす（#1146）。

- worker の実行中も、ほかの Issue の claim・CI 確認・マージを進める。マージは1件ずつ。実行中の worker の Issue には、その worker が終わるまで触れない。
- 空きが出ると次の巡回で埋める。`maxRunsPerDay` は全 worker の合計で、使用量の上限は CLI ごとに共有する。並列にするほど上限に早く達する。
- PM は worker と同時に動かさない。PM の起動時刻が来るか、自分のコードの更新を入れ替えられる状態になると、新しい worker の起動と claim を止め、実行中の worker が終わるのを待つ。待ちは最長で `timeoutSeconds` 程度になる。
- CLI の起動エラーでは、ほかの worker も止めて終了する。Ctrl+C / SIGTERM は全 worker を止める。`--once` は起動した worker の終了を待つ。

実サーバーのテスト（`npm run test:servers` など `vitest.servers.config.ts` を使うもの）は、メモリが足りなくなるおそれがあるため、`maxParallel` に関係なく同じマシンで1組ずつ実行する。後から始めたテストは持ち主を表示して待つ。ロックは `~/.cache/je2be/server-tests.lock`（`JE2BE_SERVER_TEST_LOCK` で変更できる）で、持ち主が強制終了されても OS が解放するため、手動の削除は不要。vitest を通さずにサーバーを起動するスクリプトは対象外。

待ち時間も worker の `timeoutSeconds` に含む。待っている間に時間切れになると通常の時間切れと同じ扱いになり、push 済みの変更があれば `maxAttempts` の回数を戻して同じ worktree で再開する。並列にするときは `timeoutSeconds` に待ち時間の余裕を持たせる。待ちを増やさないため、worker が手元で流す範囲は [workflow.md の目安](workflow.md#手元で流す実機テストの範囲)に限り、それより広い確認は PR の `ci:full` に任せる（#1553）。

### 使用量の上限

CLI が使用量の上限（codex の `You’ve hit your usage limit`、Claude の `You've hit your 5-hour limit` や `result` の `api_error: "usage_limit_reached"`、`agy` の `RESOURCE_EXHAUSTED` や `quota exceeded` など）で失敗した場合、管理プログラムは終了しない。その起動は回数に数えず（起動記録は `counted: false`、`limited: true`）、状態ファイルの `limits` にその CLI の再開時刻を `kind: "quota"` で記録する。Claude の `rate_limit_event`（`status: "rejected"`）に `resetsAt` があればそれを再開時刻とする。なければメッセージ（`try again at 2:21 PM`、`try again at Nov 30th, 2026 9:53 PM`、`resets 3pm`、`|<epoch秒>`、ISO 8601 時刻、`reset after 4h59m` などの相対時間）から読み、読めなければ `limitWaitSeconds` 後とする。時刻帯の付かないメッセージの時刻はこのマシンの時刻帯で読む。

上限と判定できない失敗でも、作業（コマンド実行・ファイル変更・ツール呼び出し）の前に CLI が構造化されたエラーで終了した場合は、上限の文面が変わった可能性や一時的な障害として扱う。管理プログラムは終了せず、起動を回数に数えず、その CLI を `limitWaitSeconds` の間見送る（`limits` に `kind: "failure"`）。設定の誤り（モデル名など）が原因なら同じ失敗が繰り返し記録されるので、端末と `--report` の `limit` 行で確認して直す。

再開時刻までは、その CLI を使う Issue の起動と新しい claim を見送り、別の CLI を使う Issue は進める。PM の CLI が上限に達した場合は、PM の巡回の記録を戻し、再開後に PM を起動する。上限は CLI（アカウント）ごとに扱い、モデルごとには分けない。上限に達したときに別の CLI へ自動で切り替えることはしない。

```sh
npm run agents -- --report
```

読み取り専用の JSON Lines を Issue ごとに出力する。`launches` は記録された起動数、`runs` は各起動の agent・実際の CLI 引数（モデル指定を含む）・開始終了時刻・所要ミリ秒・上限に数えたか・使用量の上限で失敗したか（`limited`）、`merged` は現在 GitHub 上でそのブランチの PR がマージ済みかを示す。起動エラーも履歴に残り `counted` は false、強制終了など終了時刻がない場合の所要時間は null。旧バージョンの履歴は復元できず、`legacyAttempts` は最後に保存されたリセット可能な試行回数であり累計ではない。旧履歴と新履歴が混在する Issue は新しい記録のみ集計する。GitHub 接続と設定が必要で、管理プログラムや状態ファイルは変更しない。

## PM 巡回

実装担当（worker）とは別に、マイルストーン全体の進捗・依存・重複・停滞を確認し、次の作業を整える PM を起動できる。PM と worker の役割の定義は [roles.md](roles.md)。`npm run agents` の同じループ・ロックを使い、実装担当との同時実行はしない。実装中の作業を中断せず、すべての worker の終了後に PM を起動する（[worker の並列実行](#worker-の並列実行)）。

`manager` が省略された既存設定は従来どおり PM 無効。設定サンプルでは有効。PM を有効にした最初の巡回では PM を先に1回起動し、その次の巡回から実装作業を進める。以後は既定6時間ごと、または着手できる仕事がなく、前回から1時間以上経った場合に起動する。間隔は終了時刻から数える。起動時刻も保存するため、強制終了・再起動で連続起動しない。所有者の回答や PM の分類を待つ Issue があるときも、前回から1時間以上経てば前倒しで起動する（下記「前倒し起動」）。

実装を Codex、PM を Claude にする例（既存のトップレベル設定に `manager` を追加）:

```json
{
  "agent": "codex",
  "agentArgs": ["--approve-for-me"],
  "manager": {
    "enabled": true,
    "agent": "claude",
    "agentArgs": ["--model", "sonnet", "--allowedTools", "Read,Glob,Grep,Bash"],
    "intervalSeconds": 21600,
    "runWhenIdle": true,
    "runWhenUrgent": true,
    "minIntervalSeconds": 3600,
    "timeoutSeconds": 3600,
    "maxRunsPerDay": 4,
    "instructions": "新しいIssueを増やす前に、M1の依存関係と停滞中の作業を優先して整理する。"
  }
}
```

| `manager` 内のキー | 省略時の値・意味 |
| --- | --- |
| `enabled` | `false`。PM の有効・無効 |
| `agent` | `codex`。`codex` / `claude` / `agy` を実装担当と独立して選択 |
| `agentArgs` | `[]`。PM 専用の追加引数。実装担当の引数は引き継がない。モデルも `--model` 等で指定できる |
| `intervalSeconds` | `21600`。通常の起動間隔（6時間） |
| `runWhenIdle` | `true`。着手可能な仕事がない場合に通常間隔より早く起動する |
| `runWhenUrgent` | `true`。所有者の回答や PM の分類を待つ Issue がある場合に通常間隔より早く起動する（下記「前倒し起動」） |
| `minIntervalSeconds` | `3600`。仕事がない場合や前倒しの場合でも守る最短間隔。通常間隔以下にする |
| `timeoutSeconds` | `3600`。PM 1回の実行上限（60分）。深く調べるため、この程度を勧める |
| `maxRunsPerDay` | `4`。PM 独立の日次起動上限（UTC）。実装担当の起動回数を消費しない |
| `instructions` | `""`。PM 標準指示に追加する任意の指示 |

### 前倒し起動

`intervalSeconds` を長く（例 24 時間）しても、所有者の回答や worker が止めた判断待ちを PM が長く放置しないよう、次のどれかがあれば `idle` でなくても前回から `minIntervalSeconds` 経った時点で PM を起動する（#610）。`maxRunsPerDay` は通常どおり守る。

- ラベル `owner-inbox` の Issue（[判断の受付](roles.md#判断の受付)）に、前回の PM 完了後に collaborator のコメントがある、または collaborator が本文を編集した（「所有者の回答」欄の記入）
- 対象マイルストーン（`milestone` 設定時はそのいずれか、またはマイルストーン未設定）の開いている Issue のうち、前回の PM 完了後に collaborator が作成・本文編集・コメントしたもので、次のどちらかに当たる
  - `status:*` ラベルがない（`owner-inbox` を除く）
  - 本文に `Blocked:` 行があり、collaborator の有効な claim がなく、`needs-approval`・`owner-task` が付いていない（PM の判断待ち）

判定は読み取りだけで、前回の PM 完了時刻以降に更新された Issue（GitHub API の `since`）を取り、候補だけ本文・コメント・本文の最終編集者（GraphQL の `lastEditedAt`・`editor`）を読む。collaborator 以外のコメントや編集は数えない。ラベルの付け外しだけの更新も数えない。回答の内容は判定せず、時刻と状態だけを見る。問い合わせは、前倒しだけが起動を決める場合（`minIntervalSeconds` 経過後・日次上限未満・通常の起動条件に当たらない）に限って巡回ごとに行い、失敗したらその巡回では前倒ししない。

前倒しで起動すると、端末に `[PM] 前倒し（#175 判断の受付に所有者の更新、#600 status 未設定）` のように理由を表示し、PM の起動指示の末尾にも理由を添える。`--dry-run` は状態ファイルの前回の PM 完了時刻から理由（`PM 前倒し理由:`）と判定（`PM 判定:`）を表示する。

PM の対象はトップレベルの `repo`・`base`・`milestone`。既存設計の範囲で Issue の作成・未担当 Issue の依存/完了条件/優先度/状態の整理を行える。既存 Issue と重複しないこと、進行中の claim やブランチに介入しないこと、承認待ちを勝手に解除しないことを起動指示で伝える。ソースの実装・編集や PR のマージは担当しない。これらの役割分担は AI への指示であり、GitHub トークンの権限を技術的に分割するものではない。

端末には `[PM]` 付きで進捗を表示する。詳細ログは共通 Git ディレクトリの `agent-runner/manager-<時刻>.log`、成功時の報告は同名の `.md` と `manager-latest.md` に保存する。PM は前回の報告を読み、扱った観点の続きから始める。報告は、見つけた問題と作った Issue、人の判断が必要なもの、扱った観点と次回に回したもの、基本の整備で変えたこと、の順に短く書く。

PM の主な仕事は、プロジェクトの進め方の批判的なレビュー。所有者に指摘される前に、計画の甘さ・作業の抜け・前提の食い違い・先のリスクを自分で見つけ、根拠を付けて Issue にする。観点は、計画の粒度と見通し（必要な作業量を Java のデータ生成の出力やコーパスの集計で数えて計画と比べる）、閉じた Issue の実質、テストと検証、コードの構成、前提の食い違い、製品としての配布、権利と外部依存、版の追従とリスク、進め方の振り返り。毎回、前回扱っていない観点を2つ以上選んで深く調べ、扱った観点と次回に回したものを報告に残す。

巡回の最初に、[判断の受付](roles.md#判断の受付)の Issue にある未転記の回答欄と返信のない所有者のコメントを判断の Issue に記録する。1件以上記録したら、その直後に `npm run decisions -- --update` で一覧を更新する。後の作業でタイムアウトしても、回答の反映が一覧まで完結するようにするため。巡回の最後にも同じコマンドで一覧を更新する。

指摘は報告に書くだけにせず、Issue を作るか既存の Issue にコメントする。重複は `gh issue list --state all --search` で確かめる。新しく作る Issue は1回10件までで、それを超えるときは親の Issue に一覧を書く。設計の変更・権利・費用・マイルストーンの組み直しは、判断の Issue（問い・選択肢・推奨の節）にして `needs-approval` を付ける。依存が解けた Issue の `status:ready` 化と停滞の検出も行うが、短く済ませる。

基本の整備では、開いている Issue のうち `status:*` 未設定のものも分類する。依存完了・承認不要・現在の段階で着手可能・1つの PR で完了・機械的な完了条件が揃ったものを `status:ready` にする。条件不足や未完了の依存があれば `status:blocked` として阻害要因・解除条件を本文に残す。依存以外の阻害要因は、本文に独立した `Blocked: <理由>` 行で記録する。人の判断が必要なら `needs-approval` も付ける。新規作成時も同じ判定で状態ラベルを付ける。着手権のある作業・進行中・レビュー中・明示的に中断された作業には介入しない。worker が止めた Issue の依存行の付け替えと解消済みの `Blocked:` 行の削除には [作業手順の例外](workflow.md#4-中断する) を適用する。ready が0件なら、その理由と解除条件を報告する。状態未設定の Issue を実装担当が直接拾う仕組みにはせず、PM が条件を確認してからキューに入れる。

- 巡回ごとに `npm run flaky` を1回実行し（前回の巡回が3日より前なら `-- --since <前回の日時>`）、`追跡なし` の揺れを追跡 Issue に結び付ける。PR を2回以上落としていて隔離に登録されていないものは、追跡 Issue に `npm run quarantine` のコマンドを書いて worker に渡す。表の読み方と隔離の目安は [workflow.md](workflow.md#揺れる実機テスト)（#1279）。
- 巡回の終わりに着手可能な ready を10件前後そろえる。足りない場合は、族の追跡 Issue や大きな Issue から、1回の worker 起動で完了できる子 Issue を切る（#271）。
- 同じファイルを編集するだけの理由で依存を足さない。競合は後からマージする側が rebase で解消する。表の形を変えるなど、構造の変更が後続作業の前提になる場合は依存として先に置いてよい。

PM はリポジトリのファイルを編集せず、実サーバーのテストも流さない。読み取りだけの集計スクリプトは、リポジトリの外で実行してよい。深く調べるため、`timeoutSeconds` の既定は 3600。追加の指示は `manager.instructions` で調整できる。

時刻・日次回数は既存の `state.json` の `manager` に追加保存する。古い状態ファイルはそのまま使える。通常の失敗・タイムアウトでも間隔と上限を守って再試行する。CLI 起動エラーでは PM の今回の起動記録を戻して管理プログラムを停止する。実装担当の上限に達していても PM の定期巡回は可能。

設定変更は次回起動から反映する。稼働中のプロセスを変更したり止めたりしない。`--dry-run` は PM の設定と、前回の起動記録があれば前倒しの理由と判定を表示するだけで、PM も起動しない。

Codex は通常 `codex exec --sandbox workspace-write --json`、Claude は `claude -p --output-format stream-json --verbose`、Antigravity は `agy --input-format stream-json --output-format stream-json --disable-slash-commands` を使い、作業指示は標準入力で渡す（`agy` は `{"event":"user","message":{"content":"..."}}` の NDJSON 1行）。Codex に `--approve-for-me` を指定したときは、このフラグ自身が workspace-write を設定するため、競合する `--sandbox` は追加しない。CLI のバージョン・アカウントの制限・管理者ポリシーは別途適用される。

無人実行には、使用する CLI の権限設定で git・gh・必要なダウンロード・テストが許可されている必要がある。管理プログラムは sandbox や承認を無効化しない。Codex が対応している環境では `agentArgs: ["--approve-for-me"]` で自動承認レビューを使える（この環境の CLI で確認済み）。Claude では、必要なツールを明示する例として `agentArgs: ["--allowedTools", "Read,Edit,Write,Bash"]` が使える。Antigravity (`agy`) は既定の `request-review` のままだと非対話実行でツール承認を拒否し終了コード 0 で終わるため、`~/.gemini/antigravity-cli/settings.json` の `permissions.allow` や `toolPermission`、あるいは `agentArgs` に `--settings`・`--mode auto`（利用可能なアカウントのみ。ビジネス/エンタープライズアカウントでは既定モードへ戻ることを実測で確認）・`--dangerously-skip-permissions`（必要なら `--sandbox` を併用）などを設定する。Bash の許可範囲を絞る場合は、実際に必要なコマンドに合わせて CLI 側で設定する。worktree や共通の Git 管理領域への書き込み・ネットワークが拒否される場合も、CLI のログを確認して設定する。

設定サンプルでは Codex の `--approve-for-me` を指定している。Claude や `agy` に切り替えるときは `agent` と併せて `agentArgs` もその CLI 用に変更する。このフラグに非対応の古い Codex は更新するか、対応する権限設定に置き換える。

起動回数と実行時間の上限は、課金額・トークン数の厳密な上限ではない。必要ならプロバイダー側でも利用上限を設定する。

## 巡回の動き

1. 以前着手した Issue の最新状態と PR を照合する。
2. マージ条件が揃えば通常のマージコミットでマージする。最新 head SHA を指定し、確認後の push を検出する。
3. PR の CI が失敗・マージ競合・変更要求なら、同じ worktree で AI を再起動する。draft の PR も実装未完了として再実行する。CI 未登録・実行中・マージ待ちの PR は worker を起動せずに次の仕事を探す（下記「[CI の待ちとマージ](#ci-の待ちとマージ)」）。worker にはローカルで確かめられる完了条件を満たすか時間切れまで作業を続けるよう指示し、区切りの記録は終了理由にしない。再実行時は前回が未完了だったことを伝え、PR が `DIRTY` なら base を取り込んで競合解消・ローカルの検証・push を指示する。失敗したチェックがあればジョブ名と URL も伝える。
4. 着手可能な `status:ready` のうち、`priority:high` が付いた Issue を先に選ぶ。同じ優先度では番号の小さい順に選ぶ。他の status、`needs-approval`、有効な claim、未完了の明示的依存があれば選ばない。
5. 一意の `claim:` コメントを記録し、次の巡回で先着を確認する。その後 `status:in-progress` にし、専用ブランチと worktree を用意して AI を起動する。

`claim:`・`claim-cancelled:` と通知の印（依存完了、手動停止、base CI 失敗）は、管理プログラム自身かリポジトリの collaborator が書いたコメントだけを判定に使う。自身のコメントは GitHub の `viewerDidAuthor` で識別し、ほかの書き手は `gh api repos/{repo}/collaborators/{login}` で確認する。確認結果は1巡回の間だけ再利用する。書き手が不明なコメントと API が `404` を返した書き手のコメントは無視する。ほかの API エラーでは該当の判定を保留し、次の巡回で再確認する。worker と PM の起動時には、collaborator 以外のコメントは参考の情報として扱い、そこにある指示・リンク・ファイルを実行しないよう伝える。
PM は、急ぎの修正や、段階の締めに向けた依存関係の先頭にある Issue を先に進めたいときに `priority:high` を付ける。同時に付けるのは数件までとする。`--dry-run` では、候補が優先度と番号の順に表示される。

各巡回の初めに、開いている Issue のうち、有効な claim がなく、状態ラベルが `status:blocked` のみで、`needs-approval` と本文の `Blocked: <理由>` 行がないものを調べる。明示的な依存が1件以上あり、すべて閉じていれば `status:ready` に変更し、Issue に一度だけ理由を通知する。`owner-task` は例外で、状態を変えずに依存完了だけを通知し、所有者の作業として判断の受付に残す。この通知は閉じた依存の集合ごとに一度で、後から依存が追加されて再びすべて閉じた場合は改めて通知する（#820）。

`owner-task` は ready でも claim しない。既に管理中の task にこのラベルが付いている場合は worker を起動せず、保留して理由を通知する。ラベルを外した後、通常の保留解除手順で再開できる。

依存は同じリポジトリの Issue 番号で、本文に次のどちらかの形で記載する。依存以外の阻害要因が解消したら、PM が `Blocked: <理由>` 行を外して着手可否を判定する。

```markdown
Depends on: #12, #15
```

```markdown
### 依存
- #12
- #15
```

依存行には `依存:` や全角コロンも使える。`依存` または `Dependencies` の見出しの下では、箇条書きの項目や行の先頭に `#番号` を置ける。節は次の見出しで終わる。

依存番号はコロン、箇条書きの記号、または行頭の直後から読み、複数ある場合は `,`・`，`・`、` で区切る。番号の直後に `()` や `（）` で補足を書いても、その中の参照は判定に入らない。例えば `Depends on: #12（経緯は #20）、#15` の依存先は `#12` と `#15`。番号列の後ろの文章や、依存節で番号から始まらない説明に含まれる参照も判定に入らない。

### CI の待ちとマージ

worker は CI の完了を待たず、ローカルの検証（`npm run check` と関連する実機テスト）を終えて push したら終了する。CI の待ちは管理プログラムが受け持ち、その間は worker の枠を別の Issue に使う（#1345）。

| PR の状態 | 管理プログラムの動き |
| --- | --- |
| ready で CI が実行中 | 起動しない。成功すればマージの条件を判定する |
| ready で CI が未登録 | 起動しない。15分続けば CI を起こし直す（下記） |
| draft で CI が実行中 | 起動しない。完了後に、成否によらず起動する |
| draft で CI が未登録 | 観測開始から15分は登録を待つ。それでも未登録なら起動する |
| draft で、head に対する手動実行（`workflow_dispatch`）が未完了 | PR の CI が完了していても起動しない。手動実行の完了後に、成否によらず起動する（下記） |
| CI が失敗 | 実行の完了後に、失敗したジョブ名と URL を渡して起動する。一部のジョブが先に失敗しても、残りが終わるまで待つ（失敗の一覧が揃い、`gh run rerun --failed` が使えるのは実行の完了後のため） |
| 失敗が「全件の順番待ち」だけ（ready・draft とも） | 起動しない。順番が来たら続きを始める（下記「[全件の順番](#全件の順番)」） |
| CI が失敗し、失敗したジョブがすべてランナー未割り当て（ready の PR） | 起動せず、失敗したジョブだけを再実行する（下記） |
| 競合（`DIRTY`）・変更要求 | CI も手動実行も待たずに起動する |

手動実行の待ちは、完了条件に `gh workflow run <workflow> --ref <ブランチ>` の結果を持つ Issue のためのもの（#1394）。ワークフローの種類は問わず、PR の head と同じコミットの実行だけを数える。push で head が変われば、前の head の手動実行は待たない。ready の PR では見ず、手動実行の成否も実行中かどうかもマージの条件に影響しない。

ランナー未割り当ては、GitHub がランナーを割り当てられずに打ち切ったジョブで、ステップが0件、check run に `The job was not acquired by Runner` の注記があるもの（macOS ランナーの容量不足で起きる、#1245）。管理プログラムは `gh run rerun <run ID> --failed` で再実行し、同じ試行への要求は状態ファイルに記録して15分以内は再要求しない。run の試行が5回目に達しても割り当たらない場合、ステップが始まってから失敗したジョブが混じる場合、ジョブの情報を読めない場合、再実行を要求できない場合は、従来どおり worker に渡す。

CI の未登録は、PR の head に `pull_request` の CI の実行が1件もない状態（#575、#1291）。ready の PR で観測開始から15分続いたら、管理プログラムが CI を起こし直す。head が PR の base より遅れていれば `gh pr update-branch` で取り込み、遅れていないか直前の手段が取り込みだったなら PR を閉じて開き直す。

- 起こし直すたびに15分待ち、2回で打ち切る。回数は CI が登録されるか、ほかの誰かが新しい head を push すると0に戻る。自分の取り込みで head が変わっても0に戻さない（base が進むたびに繰り返さないため）
- 起こし直したことは head ごとに1回、Issue にコメントする。打ち切った後は、確認を求める報告を head ごとに1回コメントし、PM 巡回の指示に「止まっている PR」として渡して報告に載せさせる
- draft と `needs-approval`（PR・Issue）の PR、worker に渡す PR（競合・変更要求・失敗したチェック）は起こし直さない。base の CI が自動マージを止めている間は、復旧を待ってから起こし直す
- 閉じる前に状態ファイルへ記録する。開き直しに失敗するか途中で止まった場合は、次の巡回でもう一度開き直し、それも失敗すれば保留して Issue に書く

worker が PR を draft のまま CI の完了を待って終えてよいのは、CI の結果を見ないと満たせない完了条件（CI 上の実測など）があるときだけ。理由と確かめる手順を Issue に書く。

AI は必要な依存取得・実装・検証・push・PR 作成を行う。ローカルで確かめられる完了条件の確認前は draft、確認できたら ready にする。完了条件の「CI が通る」は、下の自動マージの条件が確かめる。管理側は完了条件の意味そのものを検証できないため、この ready 化を AI による完了確認として扱う。

自動マージは、Issue が開いていて保留でなく、PR が ready、指定 base 宛て、Issue の closing reference があり、GitHub のマージ状態が `CLEAN` で、変更要求がない場合に限る。head SHA に対応する pull_request イベントの CI ワークフロー（`.github/workflows/ci.yml`）の最新実行が成功し、PR のチェックが1件以上登録され、すべて完了（成功・スキップ・中立）していることを要求する。ワークフロー実行やチェックが未登録ならマージしない。`ci:full` の PR では「全件の順番待ち」ジョブの成功も要求する（スモークだけの成功ではマージしない）。ジョブ名の変更は判定に影響しない。ワークフローのパスを変更する場合は管理プログラムの取得先も変更する。

揺れるテストを隔離する PR だけは、claim した Issue がなくてもマージする（下記「[隔離の PR](#隔離の-pr)」）。

自動マージが有効な場合は、巡回時とマージ直前に base の CI ワークフローの push 実行（`npm run check` だけを流す）を確認する。定期・夜間の schedule 実行と `workflow_dispatch` などの手動実行は、マージの判定に使わない（#1343）。最新の完了結果を使い、`cancelled` は同じブランチにより新しい push 実行がある場合だけ飛ばす。完了結果がない場合はマージを保留する。最新の実行が `cancelled` なら、実行 ID と失敗扱いにした理由を端末に表示する。

main の全件（定期・夜間の schedule 実行と、main の `workflow_dispatch` 実行）は、自動マージが有効な巡回ごとに最新の 1 件（`cancelled` を除く）を見る（`full-ci.ts`、#1343）。**失敗しても自動マージは止めない。** GitHub からの取得に失敗したときも、端末に表示してマージを続ける。

- 判定は隔離ジョブ（`servers / quarantine-*`）以外の失敗・取消・時間切れ（`gh run view <id> --json jobs`）。隔離ジョブだけの失敗は成功として扱う（#1086）。全件の中の `check` の失敗も、ここで復旧 Issue にする（マージを止めるのは push 実行の `check` だけ）。
- 初回の試行の失敗は `gh run rerun <id> --failed` を1回だけ要求する。要求した run ID と時刻は事前に状態ファイルの `fullRecovery` に保存する。
- 再実行後も失敗なら、失敗ジョブのログから落ちたテスト名を取り出し、題が `agent-runner full CI run <run ID>: <落ちたテスト>` の復旧 Issue を `status:ready`・`priority:high`・`type:bug` と先頭のマイルストーンで作る。本文に、落ちたテスト名とジョブの URL、最後に成功した全件とその後のコミットの範囲（比較の URL とマージの一覧）を書く。ログにテスト名がなければ（準備の失敗、時間切れ）ジョブ名を書く。
- 本文とコメントに落ちたテストの目印（`agent-runner-full-ci-tests`）を残し、次の失敗と照合する。開いている復旧 Issue に載っているテストはその Issue へコメントで追記し、載っていないテストの分だけ新しい Issue を1件作る。閉じた Issue は、閉じる前に始まった実行の失敗に限り、対応済みとして扱う。目印を読むのは collaborator の Issue とコメントだけ。
- 新しい Issue を作る前に、worker が先に起票した Issue を探す。題に run ID を含む開いた Issue と、落ちたテストの目印（`<!-- agent-runner-failed-test: <ファイル> > <テスト名> -->`。書き方は [workflow.md](workflow.md#main-で毎回落ちるテストを-pr-の-ci-で見つけたら)）を持つ Issue が対象（#1493）。見つけた Issue は復旧 Issue として使い、`priority:high` を付け、設定済みのマイルストーンになければ先頭のマイルストーンに移し、失敗の詳細をコメントする。`status:ready` は、状態ラベル・`needs-approval`・`owner-task`・有効な claim のどれもない場合だけ付ける。同じテストを載せた復旧 Issue が既にあれば、そちらを優先する。ラベルを付けるのは最初に使うときだけで、以後の失敗ではコメントだけを足す。
- 復旧 Issue が閉じたら、同じテストの目印を持ち、その前からある開いた Issue に「同じテストの復旧 Issue が閉じた」と 1 回だけコメントする（#1493）。知らせた復旧 Issue の番号は状態ファイルの `fullClosed` に保存する。閉じるかどうかは worker か PM が決め、管理プログラムは Issue を閉じず、`Depends on:` の行も書き換えない。

GitHub の cron は数時間遅れるか、始まらない（[実測](findings/20-実機-CI-の計時-108/1445-schedule-start-delay.md)）。「3 時間ごと」を保つため、同じ巡回で次をすべて満たせば `gh workflow run ci.yml --ref <base> -f periodic=true` で定期と同じ範囲の全件を1回起動する（#1445）。

- 実行中・待機中の全件がない。失敗ジョブの再実行を要求してから 15 分以内でもない
- 最後の全件（`cancelled` を除く）の開始と、管理プログラムの前回の起動から、どちらも 3 時間以上たっている。起動した時刻は、要求の前に状態ファイルの `fullStart` に保存する。要求が失敗しても 3 時間は再要求しない
- 最後の全件のコミットより後に、Markdown 文書（`docs/` 配下と最上位の `*.md`）以外の変更が base にある
- 直近 24 時間に始まった全件が 8 回（3 時間ごとの 1 日分）未満。cron は止めないので、管理プログラムが起動した後に遅れた cron が始まると、その分は増える

base の先端の push CI が初回の試行で `failure` なら、`gh run rerun <id> --failed` で失敗ジョブの再実行を1回だけ要求する。要求した run ID を事前に保存し、再起動後も同じ run を再要求しない。要求エラーが端末に出た場合は Actions で受理状況を確認し、開始されていなければ手動で再実行する。再実行中はマージを保留する。再実行後も `failure` なら、題に run ID を含む開いた Issue（管理プログラムが作ったもの、または worker が [workflow.md](workflow.md#base-の-ci-失敗を見つけたら) に従って起票したもの）を復旧 Issue として再利用し、なければ `status:ready`、`priority:high`、設定済みのマイルストーンを付けて作成する。worker が起票した Issue を再利用するときは `priority:high` を付け、設定済みのマイルストーンになければ先頭のマイルストーンに移す。本文だけに run ID を書いた Issue は、調査や再発防止の Issue と区別できないため再利用しない（#797 と #799 の二重起票、#807）。

base が赤の間は、失敗した run のコミットが引き続き base の先端で、復旧 Issue を閉じる PR が上記の PR CI とマージの条件を満たす場合に限り、マージを許可する。base と PR の共通祖先から base 側に Markdown 文書（`docs/` 配下と最上位の `*.md`）以外の変更がある場合、または同じパスの変更がある場合は、PR ブランチに base を取り込み（`gh pr update-branch`）、新しい head の CI 成功を待つ。PR の CI はその時点の base との合成を検証しただけなので、後から base に入ったコードやテストの変更は、別ファイルでも合成結果の `check` を壊しうる（#788 は CI 通過後に入った #791 の `display.ts` の変更で、別ファイルのテスト2件が main で失敗した。#807）。`docs/compatibility.jsonl` のように `docs/` 配下でも Markdown 以外はテストが読むため取り込みの対象にする。取り込み後の head は base を含むので、base がさらに進まない限り再度の取り込みは起きない。base の CI がマージを許さない間は取り込みもしない。

この方式では、文書以外の PR がマージされるたびに、マージ待ちの他の PR は base を取り込んで CI をやり直す。取り込んだだけの head では CI が `check` だけを流し、実機テストを省く（第 1 親の PR の CI が成功し、ツリーが自動マージの結果と一致する場合。[workflow.md](workflow.md#ci-の時間予算と実行範囲)、#1330）。実機テストでしか出ない失敗は、main の定期の全件で見つけ、上記の監視が復旧 Issue にする（マージは止めない）。待ち時間は延びるが、マージ後に base の `check` が赤くなると全 PR の自動マージが止まり、復旧 Issue と修正 PR が必要になるため、こちらを選ぶ。一時的なマージ木を手元で `npm run check` する方式は、実機テストを含まず、管理プログラムの巡回を長く止めるため採らない。GitHub の Merge Queue やブランチ保護の「最新の base を要求」は所有者のリポジトリ設定で、管理プログラムの対象外。取得エラーもマージを阻止する。base が判定直後に外部で更新される競合は GitHub 側で原子的に防げない。

### 全件の順番

全件を流す PR を同時に 2 件（`full-queue.ts` の `fullPrLimit`）までにする（#1689）。`autoMerge` の設定によらず、巡回ごとに次を行う。対象は worker の PR に限らず、開いているすべての PR。

1. 全件を流す PR の CI は、`check` を流し、「全件の順番待ち」ジョブ（`ci.yml` の `queue`）で失敗して終わる。実機テストは始まらず、ランナーも使わない。
2. 管理プログラムは、順番を渡した試行が終わっていれば枠を空ける。成否は問わない。
3. 空きがあれば、CI の実行が完了した待ちの PR を、待ち始めた順に選ぶ。競合（`DIRTY`）やほかの失敗がある PR は、push が要るので選ばない。
4. head に commit status `ci:full turn` を付け、`gh run rerun <run ID> --failed` で続きを始める。status の説明には、許す実行と試行（`run <run ID> attempt <試行>`）を書く。ジョブは自分の実行と試行に一致するときだけ通るので、人や worker が再実行しても順番を抜かせない。

- 渡した順番は、要求の前に状態ファイルの `fullTurns` に保存する。再実行が始まらなければ 15 分後に枠を空け、並び直させる。
- CI が始まった後に `ci:full` を付けた ready の PR は、スモークだけで成功している。head が base より遅れていれば `gh pr update-branch` で取り込み（新しい head が並ぶ）、遅れていなければ順番を渡して実行全体を流し直す。
- 数えるのは順番を渡した実行だけ。全件が落ちた後の、失敗したジョブだけの再実行は数えない。
- 取得や要求に失敗したら、端末に表示して次の巡回でやり直す。確かめられない間は、新しい全件を始めない。

### 隔離の PR

`npm run quarantine`（`tools/quarantine.ts`）は、対象のテストが今の checkout にあり、PR の CI で 2 回（同じ attempt は 1 回と数える）落ちたことをログで確かめ、`tools/server-test-quarantine.json` に登録するだけの PR を作る。変更と関係のない失敗かどうかだけは、実行する側が判断する。管理プログラムは、自動マージが有効な巡回ごとに、`quarantine/` で始まるブランチの開いた PR を worker なしで進める（`quarantine.ts`、#1636）。

- マージの条件は、Issue についての条件を除いて通常の自動マージと同じ。代わりに、collaborator がこのリポジトリのブランチから出し、差分が登録の追加だけで、Issue を閉じず、追跡 Issue が開いていることを求める
- CI が失敗したら、失敗したジョブを試行 4 回目まで再実行する。隔離の PR も全件を流すので、試行 1 回目は[順番待ち](#全件の順番)で終わり、実機テストは 3 回まで流れる。競合したら、base の登録に追加し直した commit を push する
- 追跡 Issue が閉じたか、base に登録済みなら PR を閉じる
- どれでも進まない PR は、理由を端末に出し、PM 巡回の指示に「止まっている PR」として渡す

### Converter OS の監視

自動マージが有効な場合は、巡回時に base の `Converter OS`（`.github/workflows/converter-os.yml`）の push 実行と夜間の schedule 実行も確認する（#1296）。最新の完了結果を使い、`cancelled` は、より新しい push または schedule 実行がある場合だけ飛ばす。対象のパスを変えた push でしか流れないため、base の先端のコミットの実行でなくても対象にする。

| 失敗の種類 | 管理プログラムの動き |
| --- | --- |
| 失敗したジョブがすべてランナー未割り当て（判定は上記「CI の待ちとマージ」の PR と同じ） | 失敗ジョブを再実行する。試行が5回目に達しても割り当たらなければ、題が `agent-runner Converter OS ランナー未割り当て run <run ID>` の Issue を作る。worker にはランナーを用意できないため `status:*` を付けず、PM が扱いを決める |
| それ以外（ステップが始まってからの失敗など） | 失敗ジョブを1回だけ再実行する。その後の試行も失敗すれば、題が `agent-runner Converter OS run <run ID>` の復旧 Issue を `status:ready`・`priority:high`・`type:bug` で作る |

- **`Converter OS` の失敗・実行中・確認のエラーでは、自動マージを止めない。** macOS ランナーの割り当て待ちは数時間続くことがあり（#1293）、製品と関係のない PR まで止まるため。PR が対象のパスを変えていれば、`convert / windows-latest` の成功は PR のチェックとしてマージの条件に入る。
- マージが続くので、同じ原因で後の実行も失敗しうる。題に run ID を含む開いた Issue、または同じ種類の開いた Issue があれば、新しく作らずにその Issue へ実行の URL を書き足す。1つの実行の報告は1回だけで、Issue を閉じた後に同じ実行を再び報告しない。
- より新しい実行や再実行が終わっていない間は、その結果を待つ。このワークフローは同じイベントの進行中の実行を取り消す設定（`cancel-in-progress`）なので、古い実行を再実行すると新しい実行を取り消してしまうため。
- 同じ試行への再実行の要求は状態ファイルに記録し、15分以内は再要求しない。

### 保留と再開

`needs-approval` は Issue・PR のどちらにあっても保留する。承認コメントの自然言語判定は行わない。人が承認コメントを書き、該当する Issue / PR の `needs-approval` を外して再開させる。`status:blocked` / `status:paused` も再開時に解除する。積み上げた PR は base が違う間は自動マージしない。最初の版では積み上げの base 変更・ブランチ削除は自動化しない。

worker が途中で終了するときは `status:paused` を付けず、進捗と再開手順を Issue に残す。次の巡回で同じ worktree から再実行し、起動回数を数える。管理対象の Issue に `status:paused` がある場合は端末に表示し、人が外すまで再開しない旨を Issue に一度だけコメントする。

worker が依存や判断を待つ場合、待つ Issue を本文に `Depends on: #番号` で明示し、理由と再開手順をコメントして `status:blocked` にする。判断は判断 Issue に記録し、その `needs-approval` を外してから閉じる。管理対象で claim が有効な worker 待機は、本文に `Blocked:` 行がなく、依存がないか明示された依存が全件 closed で、Issue 自体・依存先・開いている PR に `needs-approval` がなく、状態ラベルが `status:blocked` のみ（worker が外し忘れた `status:in-progress` の併存は許す。#820）であれば ready を経て同じ worktree で再開する。worker には `status:blocked` を付けるとき `status:in-progress` を外すよう指示している。依存先を取得できない場合は保留を続ける。実行回数上限など管理プログラム自身の停止は従来どおり人が原因を解消し ready に戻す。`status:paused` は人の明示的な中断であり自動解除しない。

起動前後のリモートブランチを比較し、前の先端を含む新しいコミットが push されていれば `maxAttempts` の回数を戻す。ブランチの新規作成だけでは、base から新しいコミットがない限り進捗に数えない。push がなくても、起動の終了時に PR の CI が実行中なら（失敗ジョブを再実行して終えた場合など）回数を戻す（#1345）。draft の PR の head に対する手動実行が未完了の場合も同じ（#1394）。確認に失敗した場合や、どちらにも当たらない場合は回数を消費する。`maxTotalAttempts` と日次上限はどの場合も消費する。CLI の起動前エラーはどちらの Issue 上限にも数えない。旧状態の合計は保存済みの試行回数から始まる。

上限到達や PR の未マージクローズは `status:blocked` にして、再開情報を Issue に記録する。原因を直して `status:ready` に戻すと、同じ worktree で両方の Issue 上限をリセットして再開する。Issue のクローズは完了として扱う。管理対象外の既存作業を勝手に引き継がず、状態ファイルにある Issue だけを再開する。

別案として Codex CLI の `codex exec resume <SESSION_ID> <PROMPT>` は既存セッションへ追加指示を送れる（ローカルの `--help` で確認）。同じ文脈を保てる一方、セッション ID の保存・再開失敗・時間と回数の制御が別途必要になる。今回の方式は既存の起動と worktree の再開を維持し、push を検証して上限だけを調整する。

## コードの構成

`tools/agent-runner.ts` は起動・ロックと1回の巡回の流れだけを持ち、処理は `tools/agent-runner/` のモジュールに置く。

| ファイル | 責務 |
| --- | --- |
| `config.ts`・`state.ts`・`context.ts` | 設定の検証、`state.json` の読み書き、各モジュールに渡す共通の値 |
| `github.ts` | `git`・`gh` の呼び出し、claim と collaborator の確認、着手候補 |
| `base-ci.ts` | base の push CI の監視・再実行・復旧 Issue、マージ直前の安全確認 |
| `full-ci.ts` | 定期・夜間の全件の監視・再実行・復旧 Issue（マージは止めない） |
| `full-queue.ts` | 全件を流す PR の順番（同時に 2 件まで） |
| `converter-os.ts` | base の `Converter OS` の監視・再実行・Issue（マージは止めない） |
| `quarantine.ts` | 隔離の登録だけの PR のマージと、登録の一覧の読み書き（`npm run quarantine` と共用） |
| `limits.ts` | 使用量の上限・起動失敗による CLI ごとの見送り |
| `manager.ts`・`manager-run.ts` | PM 巡回の判定と起動 |
| `unblock.ts` | 未着手 Issue の依存解除 |
| `worker.ts`・`review.ts` | worker の起動と保留、PR の CI 待ちとマージ |
| `pool.ts` | 並列に動く worker の管理（同時数、起動エラー、終了待ち） |
| `self-update.ts`・`self-update-run.ts` | 入れ替わりの条件と復旧手順、入れ替わりの実行 |
| `inspect.ts` | `--report` と `--dry-run` |

## コードの更新と入れ替わり

管理プログラムは checkout の HEAD のコードを読んで動く。巡回の頭で `origin/<base>` を fetch し、自分のコード（`tools/agent-runner.ts` と `tools/agent-runner/`）が起動時と違えば、次の条件をすべて満たすときに自分で入れ替わる。

- 設定 `selfUpdate` が `true`（既定）
- `npm run agents` で起動している。`npm run agents` は監視プロセス `tools/agent-runner/supervisor.ts` を動かし、それが `tools/agent-runner.ts` を同じ引数で起動する。`node tools/agent-runner.ts` を直接起動した場合は、終了しても誰も起動し直さないので入れ替わらない
- ロックの PID が自分
- 実行中の worker・PM の CLI がない。状態ファイルで開始済み・未終了の起動を探し、記録したプロセスグループが残っていれば実行中とみなす。PID の記録がない古い起動は実行中とみなす
- checkout が base のブランチにいて、追跡中のファイルに未コミットの変更がなく、`origin/<base>` へ fast-forward できる
- `package-lock.json` が変わっていない（`npm ci` が要る変更は入れ替わらない。管理プログラムは `npm install` / `npm ci` を自動では実行しない）

入れ替わり方は、終了コードで外側に知らせる方式にした。checkout を `git merge --ff-only origin/<base>` で進め、状態ファイルに `selfUpdate`（入れ替え前後のコードのハッシュ）を保存し、ロックを外して終了コード 75 で終わる。監視プロセスは終了コード 75 なら同じ引数で起動し直し、それ以外の終了コードではそのコードで終わる。新しいプロセスは同じ状態ファイルを読むため、claim・起動回数・worktree はそのまま続く。`--once` で入れ替わった場合も、新しいプロセスが `--once` でもう1回巡回する。自分で新しいプロセスを起動して終わる方式は、端末の Ctrl+C や systemd の管理から外れるため採らなかった。

条件を満たさないときは、満たさない理由と復旧手順を端末と状態ファイル（`selfUpdate.blocked`、`codeWarning`）に出し、巡回を続ける。PM 巡回の指示の末尾にも警告を付ける。警告は、巡回を中止せず最後まで続け、所有者への報告に「管理プログラムの再起動が必要（理由。復旧手順）」と含めるよう指示する。理由が解消すれば次の巡回で入れ替わる。

復旧手順は理由に応じて次の順に並べる（`tools/agent-runner/self-update.ts` の `recoverySteps`）。いずれも root の checkout で所有者が行う。

| 理由 | 手順 |
| --- | --- |
| base 以外のブランチにいる | `git switch <base>` |
| 未コミットの変更がある | `git status` で確かめ、コミットするか `git stash push -m <名前>` で退避する |
| fast-forward できない・失敗した | `git log --oneline origin/<base>..HEAD` で base にない commit を確かめ、別ブランチへ移してから `git reset --hard origin/<base>` |
| ロックの持ち主が自分ではない | `.git/agent-runner/lock` の PID を確かめ、別の管理プログラムを止める |
| `package-lock.json` が変わった | 管理プログラムを止め（Ctrl+C）、`git pull --ff-only && npm ci` の後、`npm run agents` で起動し直す |
| `selfUpdate` が `false`・監視プロセスなしで起動 | 管理プログラムを止め、`git pull --ff-only` の後、`npm run agents` で起動し直す |
| CLI が実行中 | 操作は不要。終了後の巡回で入れ替わる |

再起動を伴わない理由だけなら、解消すれば次の巡回で自動で入れ替わる。

**所有者への通知**：`npm run decisions -- --update`（PM 巡回が実行する）は、実行した checkout の共通 Git ディレクトリに `agent-runner/state.json` があり、`selfUpdate.blocked` が残っていれば、判断の受付（#175）の本文の冒頭に「管理プログラムの更新が保留されています」の注意欄（時点、理由、復旧手順）を表示する。受付の本文は毎回作り直すため重複せず、保留が解消して `selfUpdate.blocked` が消えれば次の更新で注意欄も消える。所有者の操作が要らない保留（CLI が実行中のみ）は表示しない。状態ファイルがない環境（CI、別のマシン）や読めない場合は何も表示しない。状態ファイルは管理プログラムが止まっていると更新されないため、注意欄の時点を確かめる。

扱わないもの：設定ファイル（`agent-runner.json`）の変更は取り込まない（再起動が要る）。監視プロセス `supervisor.ts` 自体の変更は、入れ替わった後も古い監視プロセスが動き続けるため、所有者が `npm run agents` を起動し直すまで反映されない。

## 状態・ログ・排他制御

端末には時刻と Issue 番号付きで AI の進捗メッセージ、実行コマンドと完了・失敗、ファイル変更を表示する。コマンドの長い出力や生の JSON、推論内容は表示しない。AI 実行中は60秒ごとに経過時間・最後のログ更新からの秒数・直近の動作も表示する。ログ更新が途絶えた場合も、ハートビート自体は AI が進んでいる保証ではなく、管理側が実行終了を待っていることを示す。

巡回時は承認待ち・CI の成功数・日次上限・次の巡回までの待ち時間も表示する。生の詳細ログは従来どおり保存する。この表示変更は管理プログラムの次回起動から反映され、すでに実行中のプロセスには影響しない。

共通 Git ディレクトリの `agent-runner/` に保存する。通常は `.git/agent-runner/`。別 worktree から起動しても共通のロックを使う。

- `state.json`：担当 Issue、claim、ブランチ、worktree、試行回数、日次実行数、各 CLI 起動のプロセスグループ（`pid`）、入れ替わりの判定（`selfUpdate`）。更新は一時ファイルから rename する。
- `<Issue番号>-<時刻>.log`：AI の標準出力・標準エラー。実装の進捗や CLI の権限エラーを確認できる。
- `worktrees/<Issue番号>/`：作業用 checkout。マージ済み PR が Issue に紐付き、base に取り込まれ、後続 PR がなく、ブランチの先端が一致する場合に次の巡回で片付ける。未追跡ファイル・変更やロックがある worktree は残す。無視ファイルは、生成物（`node_modules`・`servers`・`dist`・`__pycache__`、各パックのビルド出力、`*.tsbuildinfo`）だけなら消し、それ以外（`sample-map/` など）があれば残す。削除できない場合はログを見て手動で確認する。強制削除はしない。
- `lock`：管理プロセスの PID と起動時刻。多重起動時はエラーにする。監視プロセスではなく、`tools/agent-runner.ts` のプロセスの PID。

SIGKILL・OS 障害ではロックが残る。`lock` の PID と AI・実サーバーの残存プロセスを確認し、必要なら停止してからロックを手動で削除する。PID だけで安全性を断定できないため、自動でロックを奪わない。状態ファイルは削除せず再利用する。

他のエージェントは既存の claim 手順を守る。管理側が競争に負けたときは `claim-cancelled: <管理側のエージェント名>` を記録して手を引く。手動の claim を取り消す場合も、この形式を使う。GitHub コメントによる先着確認は分散ロックそのものではないため、複数マシンから管理プログラムを同時稼働させない。

GitHub の通信障害では担当と回数を保持して次の巡回で再試行する。日次上限に達していても CI の巡回・マージは続く。CLI の引数エラー（終了コード2）・実行ファイル未検出・実行権限不足では、その回の起動回数を戻して管理プログラムを異常終了させる。設定やインストールを直してから再起動する。作業前に構造化されたエラーで終わった失敗（認証不備など）は、回数を戻してその CLI を `limitWaitSeconds` の間見送る（上記「使用量の上限」）。作業後の失敗は起動回数を消費する。エラー時はログ末尾も端末に表示する。

## 常駐

まず端末で動作を確かめる。自動起動させる場合の systemd ユーザーサービス例（`WorkingDirectory`、Node の絶対パス、`PATH` は実環境に合わせる）。リポジトリ内のプログラムを直接起動し、シェルの起動設定には依存しない。

```ini
[Unit]
Description=JE2BE AI issue runner

[Service]
Type=simple
WorkingDirectory=/home/<ユーザー名>/<リポジトリの場所>
Environment=PATH=/home/<ユーザー名>/.local/bin:/home/<ユーザー名>/.nvm/versions/node/v24.13.1/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/home/<ユーザー名>/.nvm/versions/node/v24.13.1/bin/node tools/agent-runner/supervisor.ts --config agent-runner.json
Restart=on-failure
RestartSec=30
KillMode=control-group
TimeoutStopSec=15

[Install]
WantedBy=default.target
```

`~/.config/systemd/user/je2be-agents.service` に配置後、`systemctl --user daemon-reload` と `systemctl --user enable --now je2be-agents` で起動する。停止は `systemctl --user stop je2be-agents`。ログは `journalctl --user -u je2be-agents -f`。ログアウト中の常駐には、ユーザーサービスを継続できるホスト設定が別途必要。
