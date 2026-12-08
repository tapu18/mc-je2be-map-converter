## 保存済みの表示エンティティの再配置（#640）

Java 26.3 と BDS 1.26.66.1 の実測。根拠は [シナリオ](../../../scenarios/convert/display-placed.json) と Java の正解データ（`display-placed.java.json`）、および `packages/bridge/src/scenario/scenarios.servers.test.ts` の `scenario convert/display-placed`。入力は合成したもので配布マップのデータを含まない。BE の照合は3回続けて通った。

- Java で `text_display`・`item_display`・`block_display` を UUID・タグ・回転・表示フィールド付きで召喚し、UUID のスコアを付けて保存したワールドを変換した。BE の初回読み込みで再配置した個体から、ランタイムの `data modify storage … from entity` と `scoreboard players get` で読んだ `Pos`・`Rotation`・`UUID`・`Tags`・表示フィールド・スコアは、再起動の前後とも Java と一致した。各種類の個体は再起動後も1体だった（二重に再配置されない）。
- BE の表示用の個体（`je2be:text_display`）に `setRotation({x: 10, y: 90})` を書くと、`getRotation()` の縦成分は 0 になった（このシナリオの初回の実行で `Rotation` が Java の `[90, 10]` に対して `[90, 0]`）。そのため pitch は動的プロパティ `je2be:display_pitch` に保持している。
- `item.components`（`minecraft:custom_data`）と `block_state:{id, properties}` は Java の値のまま読み戻せた。

### 配布マップでの件数

`sample-map/` の18作品（ZIP 内のワールドすべて）の保存エンティティを `collectPlacedEntities` に通した件数（2026-12-08、このブランチ）。最上位の表示エンティティは 1,497 体で、乗客を含めて次のとおり。

| 結果 | text_display | item_display | block_display |
| --- | ---: | ---: | ---: |
| 再配置する | 636 | 378 | 441 |
| 乗客のため再配置しない | 103 | 108 | 0 |
| カスタムディメンションのため再配置しない | 21 | 5 | 0 |
| テキストを読めず再配置しない（`CustomName requires a static text component`） | 16 | 0 | 0 |

再配置する 1,455 体のうち 202 体の `item_display` は、1.20.5 より前の形式（`Count`・`tag`）のアイテムを持ち、そのまま保持してレポートに出す。仮想 NBT が 4,096 byte を超えたのは 26 体で、上限（32,767 byte）を超えたものはなかった。

記録と照合のコマンド：

```sh
JE2BE_SCENARIO_IDS='["convert/display-placed"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts
```

クライアントでの描画は観測に含まない。
