# 型の異なるマクロ穴と間接呼び出し（#1057）

`scenarios/convert/mixed-macro-chain.json` を Java 26.3 と変換後の BDS 1.26.70.3 で実行した。`vec3` とスコア保持者・整数の穴が同居する行で、両方とも `#mixed` を 17 に設定した。`vec3` と SNBT タグ内の穴が同居する行で生成した `probe.mixed` タグ付きの防具立てを `tp @s ~$(x) ~ ~$(z)` で移動し、両方とも位置は `[10.25, -60, 11.75]` になった。

単発ブロックと連鎖ブロックの起点は、それぞれ未対応の動的ブロック ID を含む関数を間接的に呼んだ。変換結果は両方ともランタイム経路になり、BDS のコンテンツログには該当する関数の 2 行目が `UNSUPPORTED` として出た。両サーバーで該当行の前後と呼び出し元のスコアが各 2 回更新され、連鎖の後続ブロックもスコアを設定した。

`packages/runtime-host/src/omitted-tag.servers.test.ts` では、形を固定できないマクロを含む関数を `minecraft:load` と `minecraft:tick` の両方から参照した。変換レポートはマクロ行の診断を残し、BDS はその行を失敗として記録した。関数の後続行、load・tick タグ内の他の関数、コマンドブロックから呼んだ関数のスコア更新を確認した。

根拠は `scenarios/convert/mixed-macro-chain.java.json` と `packages/bridge/src/scenario/scenarios.servers.test.ts`。召喚に `.0` で終わる x・z を渡した試行では移動後の x・z に 0.5 の差が出たため、再現条件を #1072 に記録した。
