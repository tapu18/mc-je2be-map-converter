# Silkport

Java版（JE）の配布ワールドを統合版（BE）で遊べる形に変換するコンバータ。地形は既存の変換器に任せ、コマンドブロック・データパック・Java専用エンティティの移植を担う。

- 文書の入口: [docs/README.md](docs/README.md)（設計・実測・開発手順の索引）
- 開発は複数のAIエージェントが並行して進める。役割（所有者・PM・worker）は [docs/roles.md](docs/roles.md)。起動の指示に役割がなく、所有者と対話しているときは PM として振る舞う

## 構成

| パス | 内容 |
| --- | --- |
| `packages/core` | Minecraft非依存の中核（NBT、コマンドのパーサと中間表現 `command/`、今後ランタイム中核）。ゲーム内でも動かすため Node / DOM のAPIを使わない |
| `packages/converter` | 変換器（Node）。Java ワールドの読み込みと抽出（`extract`）。CLI は `node packages/converter/src/cli.ts extract <ワールド> --summary` |
| `packages/bridge` | 検証ブリッジ（Node専用）。Java版サーバー（RCON）とBDS（検証パック経由）を起動・操作する。`JavaServer.dump()` で保存データからブロック・スコア・storage・エンティティを取り出す |
| `packages/core/src/runtime` | Minecraft 非依存のランタイム中核。契約と未実装の範囲は `docs/runtime-architecture.md` |
| `packages/bridge-pack` | BDSに入れる検証用ビヘイビアーパック。`scriptevent je2be:req <JSON>` を受け、`JE2BE_RES <JSON>` をコンソールに出す |
| `scenarios/` | 正解データのシナリオと、Java で記録した結果（`docs/scenarios.md`）。機能は先にシナリオを書いてから作る |
| `.claude/skills/` | エージェント向けの手順。`tier3-rewrite` は変換で残った未対応の仕掛けを1件、Java のコマンドか BE 側の実装で書き直し、検証して取り込む（`docs/design.md` 5.12） |
| `poc/` | PoC（実機での検証）。各ディレクトリにパック、テスト、実測結果（`results.json`） |
| `tools/` | 開発用スクリプト。`servers.json` に検証用サーバーの固定バージョン。`parse-corpus.ts` は配布マップのパース成功率の集計（`scripts/dump_commands.py` の出力を読む） |
| `scripts/` | コマンドの使用状況を調べるPythonスクリプト（既定の入力は許諾済みの `worlds/`） |
| `servers/` | 取得したサーバー一式（git管理外） |
| `worlds/` | 作者の許諾を得た作品の置き場所（git管理外）。実マップが必要なときはここを使う。登録と条件は [許諾台帳](docs/world-permissions.md) |
| `sample-map/` | 調査用の配布マップ19本（git管理外、権利上リポジトリやCIに載せない）。新しい作業では使わない（#1309）。例外の条件は `docs/design.md` 6章。使う場合は Issue に明示 |

## コマンド

```sh
npm install
npm run setup:servers   # JRE 25、Java版サーバー、BDS、Chunker（地形変換器）を servers/ に取得し、データ生成のレポート（blocks.json など）を作る（EULA同意済みとして扱う。ユーザー承認済み）
npm run setup:converter -- --accept-mojang-eula # 変換だけに必要な資材を用意する利用者向けの経路（BDS・Carpet なし。docs/setup.md）
npm run setup:mappings  # 承認済み Geyser の固定ブロック・アイテム対応表を取得し、出典・MIT 表示と共に servers/mappings/ に生成する
npm run setup:grammars  # 対象の安定版 JE の commands.json を別枠で生成する。特定の版だけなら -- 1.20.6 等を付ける
npm run validate:commands -- <commands.jsonl> --datapack <ディレクトリまたはZIP> # --world <Javaワールド> で保存された有効パック構成も指定できる。検証の版はワールドの DataVersion か --version、Java は --java か JAVA_HOME/PATH
npm run build:runtime-host # convert:world の前に、変換で使うランタイムを生成する
npm run convert:world -- <配布ZIP|Javaワールド> [--out <出力.mcworld|ディレクトリ>] # 変換してBEワールドとレポートを出す。原本・既存出力は変更しない
npm run docs:compatibility # docs/compatibility/ の生成部分を作り直す。対応する形・値・警告コードを変えたら実行する
npm run fuzz:commands   # スコア・storage・NBT の命令を seed から作り、Java と中核ランタイムの差を探す（docs/command-fuzz.md）
npm run fuzz:functions  # 関数の制御フロー・マクロ・schedule の小さなパックを seed から作り、同じように差を探す
npm run check           # 型チェック＋Nodeだけのテスト。変更のたびに通す
npm run test:servers    # 実サーバーを起動するテスト（*.servers.test.ts）。手元で流すのは変更が触るファイルまで。広い範囲は PR の ci:full（docs/workflow.md「手元で流す実機テストの範囲」）
```

TypeScriptはNodeで直接実行する（型除去）。そのため enum、namespace、コンストラクタ引数でのプロパティ宣言は使わない（`erasableSyntaxOnly`）。相対importは `.ts` 拡張子付きで書く。

## 作業ルール

- **`docs/workflow.md` の手順に従う。** Issue に `claim:` コメントを書いて着手し、worktree とブランチを分け、PR で CI を通してからマージする。区切りごとに Issue へ進捗をコメントし、途中で止まっても別のエージェントが再開できる状態にする。
- **人の判断が必要な場合は、[判断と調査を分ける手順](docs/workflow.md#人へのエスカレーション)に従う。**
- **実測した事実は `docs/findings/` の分類に新しいファイルを作り、根拠付きで残す。**
- **Script APIの仕様は記憶で書かない。** `node_modules/@minecraft/server/index.d.ts`（固定バージョン）と、BDSでの実測を根拠にする。ベータAPIは使ってよいが、利用はホスト層に閉じ込める。
- **Java側の正解は実サーバーで取る。** 期待値を手で書いたテストより、Java版サーバーで記録した結果との突き合わせを優先する。
- **未確認の仮定は実測して記録する。** `docs/design.md` の「未確認」やPoCチェックリストは、結果と根拠（テストやログ）で更新する。
- **設計を変えたいときは、根拠を Issue に書き、[判断の基準](docs/workflow.md#人へのエスカレーション)に従う。** 保存形式・生成物の形式など戻すのが高くつく変更や製品の対象・目標の変更は所有者の判断を待つ。コード構成や版追加の設計の細部などは PM が決めて報告し、必要な変更を `docs/design.md` に反映する。所有者は後から覆せる。
- **区切りごとにコミットして push する。** 1コミット1目的。`npm run check` が通る状態でコミットする。
- 出力先BEは最新版に追従する。BDSと `@minecraft/*` のバージョンを上げるときは `tools/servers.json` と各 `package.json` を同時に更新し、`npm run test:servers` を通す。
- メモリは7GB程度。Java版サーバーは `-Xmx1G` で起動し、BDSと同時に動かすのは必要なときだけにする。

## 主張の確度

文書・Issue・PR・コメントに書く主張には、確度を区別して書く。M0 で、実測していない記憶（「JE では `positioned 7 8 9` が 7.0 のまま」）が `design.md` と `findings.md` に残り、後で誤りとわかった（#10）。

| 確度 | 意味 | 書き方 |
| --- | --- | --- |
| 実測 | サーバーで確かめ、根拠のテストやデータがある | 根拠（テスト名、`results.json`、コミット）を併記する |
| 推定 | 実測から推論したが、直接は確かめていない | 「推定」と書き、前提を添える（例：「RCON がtickの合間に処理されるとすれば」） |
| 未確認 | 記憶、ドキュメント、ソースを読んだだけ | 「未確認」と書き、確かめる Issue を添える |

- `docs/findings/` には「実測」だけを載せる。推定と未確認は Issue に書く。
- ソースを読んでわかったこと（外部ツールの実装など）は「未確認」として扱う。#6 では、ソースから予想した問題（Chunker が `Version` を書かない）が実測では起きなかった。
- 実験が結論を区別できる配置になっているかを確かめてから結論を書く。#18 では、置いた順と座標順が同じ配置だったため「BE は座標順」と誤りかけた。

## 手順の落とし穴

M0 で実際に起きた失敗と、その守り方。

| 落とし穴 | 起きたこと | 守り方 | 補足 |
| --- | --- | --- | --- |
| 積み上げた PR の base ブランチを先に消す | 上に積んでいた #17 が自動でクローズされた | `tools/merge-pr.sh <PR番号>` | 上の PR の base を変更してから削除 |
| push 直後に CI を待つ | CI が未登録で `gh pr checks --watch` がすぐ終わり、#28 を CI 前にマージした | `tools/merge-pr.sh <PR番号>` で CI を待ってマージ | 単独で待つ場合は `tools/wait-pr-ci.sh` |
| 新しい worktree でパックをビルドしていない | BDS の起動待ちでタイムアウトした（ブリッジは今はエラーで知らせる） | `tools/new-worktree.sh <Issue番号>` | 初期化に失敗した場合は worktree で再実行 |
| RCON の応答を信じる | 長い応答が黙って切れ、記録が欠けた（#18 で修正） | Java の RCON の癖（`docs/findings.md`）を踏まえる。1コマンド 1,446 バイトまで | 修正済み（`packages/bridge/src/rcon.ts`） |
| `pkill -f` で自分を止める | パターンがシェル自身のコマンドラインに一致し、シェルごと終了した | プロセスの停止はスクリプトファイルに書いて実行するか、PID を指定する | — |
| 実行ごとに揺れる結果を固定する | #18 のテストが3回に1回失敗した | 新しい実機テストは3回流してから PR を出す。揺れる性質は期待値にしない | — |
