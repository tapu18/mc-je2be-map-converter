## 表示3種の召喚初期値と安定版 TextPrimitive（#461）

Java 26.3 / BDS 1.26.66.1 の実測。根拠は [初期値の正解シナリオ](../../../scenarios/convert/display-summon.json) と [Java 正解データ](../../../scenarios/convert/display-summon.java.json)、[チェーンのシナリオ](../../../scenarios/convert/display-summon-chain.json) と [Java 正解データ](../../../scenarios/convert/display-summon-chain.java.json)、[再起動テスト](../../../packages/runtime-host/src/display.servers.test.ts)。入力は合成したもので配布マップのデータを含まない。

- `text_display`・`item_display`・`block_display` の既定値・指定値を Java で召喚後に `data get` と storage コピーで読み、変換したランタイムの値と比較した。複合体変形と、倍率2・平行移動 `[1,2,3]` の行列は同じ float リスト4組に正規化された。既定の変形は移動ゼロ、倍率1、両回転 `[0,0,0,1]`。
- `start_interpolation:3` を与えても読み取りパスはなく、`execute store success` は0。`interpolation_duration` と `teleport_duration` はそれぞれ6と4を返した。既定値は双方0。
- 既定の `item_display` には `item` が存在しなかった。指定した剣の `count:1`、`minecraft:damage:7`、`minecraft:custom_data:{probe:7s}` はコピーできた。既定の `block_state` は文字列 `minecraft:air`、軸を指定した原木は `id`・`properties.axis` の複合体だった。
- 既定のテキストは空文字、背景は `1073741824`、不透明度は `-1b`、行幅は200、行揃えは `center`。`shadow`・`see_through`・`default_background` は0。指定したスタイル付き子成分も Java 正解と一致した。
- コマンドブロックの同じチェーンで3種を召喚し、Java 種類で選択して `data get` した値、座標と90度のヨーが一致した。
- 生成パックを `@minecraft/server:2.11.0`、`betaApis:false` で起動し、`TextPrimitive` の個体への関連付け、静的文字、倍率2、描画距離128、深度テスト無効、緑の背景を読み戻した。Java の ARGB `1073807104` のアルファは `64/255` に相当し、BDS の読み取り値は `0.250980406999588` だった。
- BDS の保存・再起動後も3個体の ID・論理 UUID・型付き動的プロパティが一致し、テキスト形状が再構築された。重複 UUID の召喚と空タグによる初期化失敗は個体を増やさず、`kill @e[type=text_display]` 後は形状が0件になった。

Java の正解シナリオ2件と BDS の再起動テストをまとめて実行するコマンド：

```sh
JE2BE_SCENARIO_IDS='["convert/display-summon","convert/display-summon-chain"]' npx vitest run --config vitest.servers.config.ts packages/runtime-host/src/display.servers.test.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```

クライアント描画・補間の一致はこの観測に含まない。
