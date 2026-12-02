## execute 条件の比較領域と草の伝播（#518）

Java 26.3 の flat ワールドで、`convert/execute-conditions` の比較領域に置いた土（`21 -60 20`、`21 -60 24`、`21 -60 28`）は草ブロックに変わった。`playtest.servers.test.ts` の `execute-conditions comparison fixtures survive random ticks` は setup 後の領域を保存データから読み、`minecraft:random_tick_speed 4096` で20 tick 進めて再読込する。修正前の土の配置では草への変化によりこの検査が失敗した。

修正前の配置を使い、ランダム tick 速度512でボタンを繰り返し押す追加観測では、20回中5回で `unless_blocks_all_same = 1` を記録した。その5回の保存データでは `21 -60 20` と `21 -60 24` の片方だけが草ブロック、もう片方が土だった。速度3の元のボタンテストは単独で成功する場合もあった。比較領域を鉄ブロックに置き換え、草の伝播を比較結果に持ち込まない配置にした。回帰検査は比較領域全体が変化しないことを確かめる。
