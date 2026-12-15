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
