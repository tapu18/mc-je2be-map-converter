# データパック構造物の配置（#950）

Java 26.3（DataVersion 5023）と BDS 1.26.70.3 を `convert/place-template` で照合した。Java が読み込む構造物は 2×1×3 の非対称な配置で、金・ダイヤモンド・エメラルド、明示 air、未記録セルを含む。

- Java は指定位置を回転・反転の原点にする。BDS の `structure load` は変換後の領域の最小座標が配置位置になる。幅と奥行きからその座標を求め、Java の `front_back` を BDS の `z`、`left_right` を `x` に対応させると、回転と反転を併用したときも配置が一致した。
- 明示 air は下地の鉄ブロックを消し、構造物に記録されていない位置の鉄ブロックは残った。
- 関数からの配置では座標省略・絶対座標・相対座標を、コマンドブロックからの配置では視線基準の座標を照合した。7 回の配置を合わせた 42 セルで同じブロックになった。

根拠は [シナリオ](../../../scenarios/convert/place-template.json) と [Java の記録](../../../scenarios/convert/place-template.java.json)。
