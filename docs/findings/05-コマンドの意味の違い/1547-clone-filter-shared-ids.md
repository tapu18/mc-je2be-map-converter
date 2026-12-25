# 旧 ID を引き継ぐ種類の `clone … filtered`（#1547）

対象: Java 26.3、BDS 1.26.71.1。
根拠: シナリオ `datapack/clone-shared-id`（関数）と `convert/clone-shared-id-chain`（コマンドブロックのチェーン）。どちらも Java の記録と BDS の結果が一致する。

BE の `clone … filtered stone` は花崗岩なども写す。BE の `fill … replace stone` は区別する。別の種類にも一致するのは、[#1477 の表](../04-Script-API/1477-get-blocks-filter.md)の 12 種類。

コマンドブロックの `clone` はチェーンごとランタイムに回す。ランタイムは、写す範囲に別の種類があるときだけ、種類の ID を比べて 1 個ずつ写す。別の種類がなければ、BE のコマンドのまま実行する。

一致を確かめた形:

- 12 種類の `normal`・`force`・`move`。写した先と、写した後の元の場所
- 状態付きの条件（`anvil[facing=north]`、`cobblestone_wall[up=true]`）
- 相対座標とローカル座標
- 写す先に花崗岩や同じブロックがすでにある場合。Java は、同じブロックへ写したものも個数に数える
- 範囲が重なる `force` と、重なるため失敗する `normal`
- 水入りの塀（コマンドブロックだけ。ブロックの種類と向きを比べた）
- 別の種類が混ざる範囲の、写した個数（`execute store result`）

1 個ずつ写すと、範囲が大きいほど時間がかかる。石 16,383 個と花崗岩 1 個の範囲（32×32×16）は、1 tick の上限（4,000 ms）で止まらずに最後まで写せた（一時シナリオで 1 回）。

BE のコマンドのまま実行する `clone` は、個数が Java と違う（5 個を写して Java は 5、BE は 1。#1102）。
