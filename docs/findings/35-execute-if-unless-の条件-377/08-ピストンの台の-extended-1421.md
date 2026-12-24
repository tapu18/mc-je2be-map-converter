# ピストンの台の `extended`（#1421）

Java 26.3、BDS 1.26.71.1。`piston`・`sticky_piston` の `extended` は BE のブロックの状態に残らない。BE ではピストンの部品（`minecraft:piston`）の `state` から読める。

## 伸縮の間の見え方

上向きのピストンと粘着ピストンを、押すブロックなし・石・黒曜石（押せない）の3通りで置き、動力を入れて切った。Java は毎 tick、tick 関数と tick の合間（RCON で呼ぶ関数）の2か所から、BE は変換したワールドで tick ごとに調べた。

| 段階 | Java の台 | BE の `state` |
| --- | --- | --- |
| 伸びる途中（2 tick） | `extended=true` | `Expanding` |
| 伸びた後 | `extended=true` | `Expanded` |
| 縮む途中（2 tick） | `moving_piston`（ピストンではないので、`extended` のどちらの値も成立しない） | `Retracting` |
| 縮んだ後、動力があっても押せないとき | `extended=false` | `Retracted` |

- 変換前に伸びていた台は、変換後のワールドを開いた時点で `Expanded` だった。
- 動力のブロックを置いてから台が変わるまでの時間は同じではない。BE は、Java より 2 tick ほど遅く動き始めた。
- 頭の位置は、BE では伸び始めから `piston_arm_collision` になる。Java では伸びる途中の 2 tick は `moving_piston`（[#1414 の実測](07-ピストンの頭の-short-1414.md)）。この違いは #1473 で扱う。

根拠は `packages/bridge/src/piston-extended.servers.test.ts`。26.3 より前の版では測っていない。

## BE での判定

ランタイムが部品の `state` を上の表のとおりに読むと、次のすべてで Java と一致した。

- 台：6方向のピストンと粘着ピストン。変換前に伸びていたもの、変換後に伸び縮みするもの
- 条件：ID とデータパックのブロックタグの `extended=true`・`extended=false`、向きの違うもの、`extended` を書かないもの（ID）の、それぞれの `if` と `unless`。関数とコマンドブロック
- 途中：伸びる間は `extended` のどちらかが必ず成立し、縮む間にどちらも成立せず、`piston` の条件も成立しない tick がある

根拠は [シナリオ](../../../scenarios/convert/piston-extended.json) と Java の正解データ（`.java.json`）。

## 許諾作品での確認

「巻き戻しサテライト ver1.4」（作者 Sukyakura）の変換では、`#push:special/piston[extended=…]` の警告 `DP_BLOCK_TAG_AMBIGUOUS` が 42 件から 0 件になり、ほかの警告は変わらなかった。変換のレポートで、変更前後を比べた。BDS での動作は未実施。
