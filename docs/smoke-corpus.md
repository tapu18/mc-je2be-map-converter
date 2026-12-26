# 配布マップの BDS 起動確認（#904）

ローカルの配布 ZIP を Java ワールドに展開し、製品の変換 CLI を通して BDS で起動する。既定の回はプレイヤーの接続、チャンクの追加読み込み、入力の再現を伴わない。`--player` を付けると、同じ変換結果を写して、擬似プレイヤー 1 人を初期スポーンに入れた回も続けて観測する（#1302）。配布データにアクセスできる環境で手動実行する。入力は[許諾台帳](world-permissions.md)に登録した作品（`worlds/`）にする。調査用の配布マップは新しく流さず、段階1の締めの物差しにも使わない（#1373）。

```sh
npm ci
npm run setup:servers
npm run setup:mappings
npm run setup:grammars
npm run build:runtime-host
npm run smoke:corpus -- --input worlds --player --out /tmp/smoke-1
npm run smoke:corpus -- --input worlds --player --out /tmp/smoke-2 --previous /tmp/smoke-1/report.json
```

- 入力ディレクトリ直下の `.zip` をファイル名のバイト順に並べ、0 から連番を振る。配布 ZIP が入れ子なら、その中からもワールドを探す。複数のワールドは作品の下に別々の連番で記録する。ZIP が独立したデータパックだけを持つ場合など、ワールドを発見できなければ `no_world` になる。
- `--out` には新規ディレクトリを指定する。`report.json` と `report.md` が完成品で、実行中は `progress.json` が処理済みの作品を記録する。`report.md` の先頭に、変換レポートの `UNCLASSIFIED`（規則表にない理由）の件数を作品ごとに出す。0 件でなければ規則を足す（#1301）。変換・起動などの個別結果は成功・失敗を含めて集計する。
- `--ticks` の既定値は 600。比較には同一の ZIP セット、並び順、tick 数を使う。入力を更新した場合は基準を取り直す。`comparison` に同値の項目と変わった項目が並ぶ。両方で計測できた数値の差は今回から前回を引く。
- `--player` の回は `report.json` の各ワールドの `bedrockPlayer` に入る（なしの回は `bedrock`）。入れ方は [output-validation.md の「2 つの回」](output-validation.md#2-つの回1300)と同じで、右クリックはしない。集計の表・失敗の理由はなしの回だけを数え、「tick の所要時間」の表は両方の回を並べる。
- 他の worktree の実サーバーテストと同時に動くと tick の時間が狂うため、開始時に実サーバーテストと同じロックを取り、空くまで待つ。型検査や `npm run check` も計測中は流さない。
- 変換用の Node プロセスと Chunker の終了後、同じワールドを BDS で観測する。Chunker の Java ヒープ上限は 2 GiB。次の変換に進む前に BDS を停止する。同じ worktree の BDS を使うテストは計測後に実行する。一時ワールドにはディスクの空きが必要になる。
- 作品本文、アーカイブのパス、作者、独自関数名、コマンド、変換レポート原文と BDS の生ログは集計に出さない。関数はワールド内のパスの辞書順で `fn-1` から割り当てる。関数セットを変更した実装間では同じ番号が別の関数を指すことがある。プローブ、ワールド、変換レポートは実行中の非公開一時ディレクトリに置き、終了時に片付ける。

## 観測項目

| 項目 | 集計の根拠 |
| --- | --- |
| 変換 | CLI の終了状態と変換レポートの警告コード。対応済みの版の文法が未導入なら `missing_grammar`、対象外の版なら `unsupported_version`。未導入の版があれば開始時にも警告する |
| BDS とパック | BDS の起動ログと、生成パック内のプローブが受け取る初期化開始。別の検証パックや観測用 ticking area は追加しない |
| コンテンツエラー | 起動から観測終了までの BDS コンテンツログのエラー行数。ログ本文は破棄する |
| load と tick | パックの初期化、`minecraft:load` と最初の N tick の区間別に、ランタイムの停止と診断を集計する。ランタイムが停止した場合は停止件数を記録し、BDS の観測窓は継続する |
| 関数の失敗 | 区間・関数番号・コード別の発生回数と異なる失敗行の件数。条件が成立しない行、対象がない分岐、明示的な `return fail` は除く。関数の読み込み・マクロ展開の失敗は `FUNCTION_PREPARATION` のイベントとして数える。Bedrock ネイティブのコマンドブロック本体の結果はこの指標の対象外 |
| 失敗の理由（`failureReasons`、#1283） | 関数の失敗を区間・コード・分類別に数えた発生回数（`events`）と異なる失敗行（`lines`）。1 行が複数の理由で失敗すると、分類ごとに 1 行と数えるため、コード別の行数より多くなることがある。関数の全体の失敗は `events` だけに入る。分類は下の「[失敗の理由の分類](#失敗の理由の分類)」 |
| tick タグ | 空でない `minecraft:tick` の呼び出しをランタイムが開始したか |
| リピート CB | ランチャーの呼び出し元がリピート CB だった、または保存されたリピート CB の `LastExecution` が観測終了時刻までの値だった場合に実行を観測したとする。後者の出典は BDS の LevelDB WAL |
| `report.md` の「tick の所要時間」（#1302） | 回ごとの `runTick` と「保存まで」（`stats.withCommit`、`runTick` の始めから状態の保存の終わりまで。保存まで終えた tick だけ）の中央値・95%・最大・50 ms を超えた tick の数、観測窓の TPS、開始した関数の数。開始した関数が 0 や少数の回は、仕掛けが動いていないだけなので、負荷の見込みに使わない。「保存まで」の中央値が 50 ms を超えた回は、`hostByFunction` をホスト操作の種類ごとに足した 1 tick あたりの時間と回数も出す。計時は観測用のプローブだけにあり、利用者に渡すパックには入らない。初期スポーンから離れた場所の負荷は見えない |
| `stats`（#1300） | 観測窓で実行を始めた関数の数（区間の終わりまでの累計）と同梱した関数の数、達成した進捗の数、tick ごとの `runTick` の所要時間（中央値・95%・最大、50 ms 超の tick 数、1 ms 単位）、1 回の実行の分岐の最大と上限。`slowTicks` は時間予算を超えて保存まで終えた tick の数。意味と限界は [output-validation.md の「2 つの回」](output-validation.md#2-つの回1300)。`runTick` の時間は実行ごとに揺れる前提で読む（下の「揺れる項目」）。#1313 から、観測窓の実時間と進んだ tick（`window`、TPS の材料）、`runTick` の段階別の時間（`stages`）、ホスト操作を呼び出した関数番号ごとの時間と回数（`hostByFunction`）、`readBlockNbt` が 1 tick に読んだブロックの数（`blockNbtBlocks`）も出す。この計時はホスト操作ごとに `Date.now()` を呼ぶため、`runTick` を数 ms 増やす（`docs/findings/08-性能/1313-map-01-player-tick-stages.md`） |

集計の「—」は観測できなかった項目を示す。BDS が停止した、パックが起動しなかった、またはタイムアウトした区間で件数が 0 の場合、失敗が存在しないという判定はできない。リピート CB は、未ロードのチャンクや保存されなかった実行を判定できない。保存された DB でも WAL から SST に移った記録は参照できない。完走した観測で証拠がなければ 0、完走できず証拠も得られなければ「—」になる。

## tick の内訳（#1443）

1 本のワールドが 1 tick に何へ時間を使うかは、`npm run profile:tick` で測る。性能の変更の前後を比べるときも、これを使う。

```sh
npm run profile:tick -- --input <配布ZIP> --out <新しいディレクトリ> [--runs 3] [--ticks 100] [--modes plain,lines,calls,capacity,unchanged,skip,skipTimed,skipCheck] [--retries 2]
npm run profile:tick -- --converted <変換済みワールドのディレクトリ> --out <新しいディレクトリ>
```

変換は 1 回だけ行い、計測の種類とプレイヤーなし・ありごとに BDS を起動し直す。計測中は実サーバーテストと同じロックを持つ。出力の `report.json` と `report.md` は作品の関数名を含むため、リポジトリに入れない。

| 種類 | 測るもの | 回数 |
| --- | --- | --- |
| `plain` | `runTick` の時間だけ。前後の比較にはこの値を使う | `--runs` |
| `lines` | 関数と部分（解釈、ホスト操作の種類、スコアの射影など）ごとの排他時間。足すと `runTick` になる。許諾作品 1 本目で中央値が 6〜15 ms 増える | `--runs` |
| `calls` | ホスト操作と Script API の回数、同じ tick の中の繰り返し、委譲したコマンドの形、marker の費用、操作 1 回の費用。遅くなるので、`runTick` の時間は使わない | 1 |
| `capacity` | ランタイムを止め、コールバックが一定時間を使うときの tick の間隔 | 1 |
| `unchanged` | 前の tick と同じ状態を読んだ行の数と時間（#1518）。`--modes` に書いたときだけ流す。前半の tick で行ごとに読んだ値・結果・書き込みを記録し、後半は行の時間だけを測って、前半の区分で分ける。区分の意味は [`poc/unchanged-lines`](../poc/unchanged-lines/README.md) | `--runs` |
| `skip`・`skipTimed`・`skipCheck` | 何も変えない行を飛ばす試作（#1593）。`skip` は飛ばした数と `runTick`、`skipTimed` はさらに比べ直しなどの部分の時間と、走らせた行の時間を理由ごとに、`skipCheck` は飛ばすはずの行も動かして結果の違いを出す。`--modes` に書いたときだけ流す。`plain` と比べるのは `skip` | `--runs`（`skipCheck` は 1） |

ロックで避けられるのは、ほかの実サーバーテストと計測だけ。`npm run check` などとは重なることがあり、重なると中央値が 1〜2 割以上大きく出る（[実測](findings/08-性能/1553-check-overlap.md)）。そのため回ごとに、観測窓の間に計測以外（計測の Node プロセスと BDS を除く全プロセス）が使った CPU 時間を `/proc` から求め、`report.json`（`observation.otherCpu`）と `report.md` に出す（#1560）。

- 平均で 1 コア分（`tools/tick-profile.ts` の `OVERLAP_CORES`）を超えた回は、ほかの作業と重なったとみなし、`--retries` 回（既定 2）まで測り直す。しきい値の根拠は[実測](findings/08-性能/1560-overlap-detection.md)
- 上限まで超えたら、いちばん少なかった回を「重なり」の印（`overlapped`）付きで残す。印の付いた回は前後の比較に使わず、空いてから測り直す
- 採らなかった回の CPU 時間も `attempts` に残る
- `capacity` は観測窓の後に測るため、その計測の終わりまでを含める
- 「開始時の負荷」では重なりを見分けられない
- 印がない回にも 1 コア未満の作業は混ざる。前後の比較は、計測中に自分の check を流さず、交互に 3 巡以上測る
- 測り直しの間も実サーバーテストのロックを持つ。印が付いてもよい計測では `--retries 0` を指定する

結果の例は[許諾作品 1 本目の実測](findings/08-性能/1443-permitted-work-1-breakdown.md)。

## 失敗の理由の分類

表の正本は `packages/runtime-host/src/probe/failure-reasons.ts`（#1283）。プローブがワールドの中で理由を分類名に置き換え、分類名と件数だけを出す。理由の原文、ID、座標、関数名は出さない。表にない理由は `other` に数え、`report.md` の「失敗の理由の分類」に全体に占める割合を出す。`other` が多ければ表に足す。

| 区分 | 分類 |
| --- | --- |
| 観測の作り方による（プレイヤーなし・未ロード） | `unloaded_position`、`no_player` |
| Java でも起きる | `no_entity`、`too_many_targets`、`wrong_target`、`unknown_objective`、`unknown_function`、`unknown_resource`（ボスバー・進捗など）、`no_score`、`path_not_found`、`nothing_changed`、`invalid_value`、`trigger_not_enabled`、`out_of_world`、`area_too_large`、`macro_arguments` |
| BE・変換由来 | `unsupported`、`no_be_command`、`native_syntax`、`no_block_mapping`、`ambiguous_block_state`、`no_item_mapping`、`host_cannot_read`、`bedrock_rejected`、`macro_shape`、`undecodable_line`、`rewrite_failed` |
| 理由だけでは決まらない | `native_failed`（委譲したコマンドの成功件数が 0）、`entity_unavailable`、`unloaded_or_other`（未ロードと別の原因が同じ文になる）、`budget_exceeded`、`other` |

区分は理由の文から決めたもので、行ごとに Java と突き合わせた結果ではない。たとえば `no_entity` は、プレイヤーがいないことや、変換で消えたエンティティが原因のこともある。`failureReasons` のない古い `report.json` と `--previous` で比べると、分類の前回の値は「—」になる。

## 揺れる項目

同じ入力・実装で2回以上実行して確かめた区分（[実測 #904](findings/14-コーパス追加調査-15-保存データの静的計数/02-配布マップのBDS起動確認の再現性-904.md)、[再計測 #1198](findings/14-コーパス追加調査-15-保存データの静的計数/03-配布マップのBDS起動確認の再計測-1198.md)）。

| 区分 | 項目 | 前回との差の読み方 |
| --- | --- | --- |
| 揺れなかった | 変換の成否、警告コード別の件数、起動・load・完走、ランタイム診断、`tick` タグ、リピート CB | 差は実装か入力の変化として調べる |
| 一部の作品で揺れた | 関数の失敗の発生回数（`events`）、コンテンツエラーの行数、まれに失敗した行の数（`lines`）、時間予算で止まったときに超過を報告した関数 | 実行ごとに分岐が変わる作品がある。小さな差は同じ実装でもう一度流して確かめる |
| 揺れた（[実測 #1302](findings/08-性能/1302-smoke-corpus-tick-times.md)、2 回） | tick の時間の 95%・最大、中央値、50 ms を超えた tick の数、観測窓の実時間 | 代表マップで、中央値は 2 ms、95% は 2 ms、最大は 12 ms、50 ms 超は 1 tick の差が出た。最大と、数 tick の超過だけで性能の変化と判断しない |
