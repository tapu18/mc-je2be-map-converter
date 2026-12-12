# 回転・経験値レベル・エンティティ種別タグのセレクタ（#581）

Java 26.3 と BDS 1.26.66.1 で、`scenarios/datapack/selector-rotation-level-type-tag.json` を実行し、変換後のランタイムのスコアを同名の `.java.json` と照合した。

- ピッチ `..0` は 0 度を選び、−15 度と +15 度を外した。ヨー `170..-170` は 170 度と −175 度を選び、0 度を外した。`y_rotation=170` は 170 度を選んだ。
- `level=5..` はレベル 5 と 6 を選び、4 を外した。`@e[level=0..]` は種別タグ照合用に配置した非プレイヤーを選ばなかった。BE のホストは安定版 `@minecraft/server` 2.11.0 の `Player.level` を使った。
- バニラ `#minecraft:skeletons` は配置したスケルトンホースを選んだ。別のタグとバニラタグを参照するカスタムタグは、防具立てとスケルトンホースを選んだ。空タグと存在しないタグの一致数は 0 で、存在しないタグの否定は対象 3 体すべてを選んだ。

バニラタグの取得元は、Mojang 配布の版固定 `server.jar` に含まれるサーバー JAR の `data/minecraft/tags/entity_type/`（旧版では `entity_types/`）。種別 ID の確認には同じ版のデータ生成器が出力する `reports/registries.json` を使う。配布元は `tools/servers.json` と `tools/java-grammars.json` に版とハッシュを固定している。

BDS 1.26.66.1 の短い Script API 試験では、`spawnEntity` で作った `minecraft:boat` と `minecraft:chest_boat` の `getComponents()` に `minecraft:variant` と `minecraft:mark_variant` がなく、`oak_boat`、`spruce_boat`、`oak_chest_boat`、`bamboo_raft`、`bamboo_chest_raft` は種別 ID として拒否された。木材別の再配置と種別の識別は #879 で追跡する。
