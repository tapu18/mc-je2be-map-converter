# Tier3 で見張り所の進行門を書き直す（#903）

Java のアイアンゴーレムが区画内の対象を選んだ後、襲撃役がいる区画の進行門を開く自作ワールドを使った。東の区画には訓練役がいる。対象を記す関数と、その印を読んで通行を許可する関数に分け、変換レポートは書き手の `execute on target` にだけ要対応を出した。コマンドブロックは関数を起動する。通常モブの攻撃対象を選んだ根拠は [#965 の実測](../04-Script-API/965-execute-on-target-attacker.md) にある。

## 元の仕掛け

2026-12-15 に Java 26.3、Chunker 1.21.0、BDS 1.26.70.3、変換器 `a8bbe3c38833814f71a731538aac1c5175e0c40b` で実施した。自作の `guard-gate` シナリオを `JE2BE_SCENARIOS_DIR` に置き、`packages/bridge/src/scenario/scenarios.servers.test.ts` の `java matches the golden data` で正解を記録した。正解 JSON の SHA-256 は `27e78648fd24ef8b175acbf3b7dc572ebebfbda20310a521f22dcb3f064b5290`。

| 必須観測 | Java の記録 | 元の BDS |
| --- | --- | --- |
| 西の通行許可スコア | 1 | 0 |
| 西の門 | 空気 | 鉄ブロック |
| 東の通行許可スコア | 0 | 0 |
| 東の門 | 鉄ブロック | 鉄ブロック |
| 入口の起動回数 | 1 | 1 |

元の `bedrock matches the golden data` は5項目を観測し、西のスコアとブロックの差分で失敗した。元ワールドを CLI で変換した JSON レポートの要対応は `DP_EXECUTE_TARGET` 2件だった。観測はスコアとブロックに限定した。

## 検証コマンドの終了状態

skill 手順7の実行ループで、照合コマンドを終了コード17で失敗させると、ループは初回で止まり終了コード0を返した。検証の成否を終了コードで伝える修正は #1074 に記録した。

[Issue #903 の実行記録](https://github.com/tapu18/mc-je2be-map-converter/issues/903#issuecomment-7725963800)

## 最初の入力で起きた個体消失と未対応報告

別エージェントは skill の手順4に沿い、書き手と警告の出ない読み手をパック内のタグ名で探し、呼び出し元を変換レポートで照合した。この確認に約1分を要した。

| 案 | Java | BDS | Java/BDS 照合の実行時間 |
| --- | --- | --- | --- |
| 見張り役の近傍で対象を探し、見張り所ごとの印を付け、判定関数で読む | 5項目一致 | 西の2項目が不一致 | 45.60秒 |
| 印の受け渡しを廃止し、判定関数で見張り役と区画の襲撃役の両方を探す | 5項目一致 | 西の2項目が不一致 | 42.54秒 |

元の変換レポートには、ゾンビの `NoAI` を設定できない旨が出た。別の診断実行では、BDS 初期化直後に両区画でタグ付きゾンビ各1体、体力各20を観測した。点検を起動する直前には両方が消失し、ゴーレム2体は初期位置から移動して負傷していた。点検時点で生存個体を探す両案は不採用とした。試行ログは `rewrite-attempt-1-run-1.log` と `rewrite-attempt-2-run-1.log`、追加観測は `rewrite-attempt-1-probe.log` にある。

初案に `status: unsupported`、空の `files`、実機差分を記した `reason` を指定して `convert --rewrites` に渡した。`differences` を省くと、JSON と Markdown に入力形式のエラーが出た。同じ申請に `differences: []` を追加すると、両レポートに西のスコアと門の不一致を理由として記録した。元の警告2件は残り、`TIER3_REWRITE_REJECTED` が1件加わった。この入力形式の改善は #1076 に記録した。

[Issue #903 の試行記録](https://github.com/tapu18/mc-je2be-map-converter/issues/903#issuecomment-7726041383)
