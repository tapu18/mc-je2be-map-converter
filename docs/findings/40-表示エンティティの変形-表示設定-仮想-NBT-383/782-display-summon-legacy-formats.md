## 表示エンティティの旧形式 block_state・型の混ざった数値リスト・解読できない変形（#782）

Java 1.20.6・1.21.4・1.21.10・26.2・26.3 の実測。根拠は [旧形式のシナリオ](../../../scenarios/convert/display-summon-legacy.json) と版別の Java 正解データ（`display-summon-legacy.java*.json`）、[混在リストのシナリオ](../../../scenarios/convert/display-summon-mixed-lists.json) と版別の Java 正解データ（`display-summon-mixed-lists.java*.json`）。突き合わせは `packages/bridge/src/runtime-display.data.test.ts`。入力は合成したもので配布マップのデータを含まない。各版の記録は3回とも同じだった。

- `block_state:{Name:"minecraft:stone"}` と `{Name:"minecraft:oak_log",Properties:{axis:"x"}}` は、1.20.6〜26.2 では指定どおり保存された（読み戻しも `{Name, Properties}`）。26.3 では `Name` を読まず、どちらも文字列 `minecraft:air` になった。
- `Name` と `id` を両方書くと、1.20.6〜26.2 は `Name`、26.3 は `id` を採った。`Name` がなく `Properties` だけの場合、1.20.6〜26.2 は `{Name:"minecraft:air"}`（`Properties` なし）、26.3 は `minecraft:air` だった。どの入力でも召喚自体は成功した（`execute store result` が1）。
- `translation:{0:1f,1:2f,2:3f}` のような添字キーの compound や長さ2の `translation` を含む変形は、5版とも変形全体が既定値（移動ゼロ・倍率1・両回転 `[0,0,0,1]`）になった。同じ変形に書いた正しい `scale:[2f,2f,2f]` も適用されなかった。召喚は成功した。
- `translation:[0,0.5f,1d]` のように int・float・double が混ざったリストは、1.21.10・26.2・26.3 で float の `[0,0.5,1]` として保存された。16要素の行列 `[2,0f,…,1]` も同様に移動 `[1,2,3]`・倍率2 になった。1.20.6・1.21.4 では SNBT の解析エラー（`Can't insert TAG_Float into list of TAG_Int`）で命令が実行されなかった。

変換器は、26.2 以前の版でパースした `summon block_display` の `block_state` を、版境界の正規化（`normalize-26-3-display.ts`）で 26.3 の `{id, properties}` に書き換える。

記録と照合のコマンド：

```sh
JE2BE_SCENARIO_IDS='["convert/display-summon-legacy","convert/display-summon-mixed-lists"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts -t java
JE2BE_JAVA_VERSION=1.21.10 JE2BE_SCENARIO_IDS='["convert/display-summon-legacy","convert/display-summon-mixed-lists"]' npx vitest run --config vitest.servers.config.ts packages/bridge/src/scenario/scenarios.servers.test.ts -t java
```

1.20.6・1.21.4 では混在リストのシナリオを除く。クライアント描画は観測に含まない。
