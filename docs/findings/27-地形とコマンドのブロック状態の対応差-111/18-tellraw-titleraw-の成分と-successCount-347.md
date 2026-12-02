### tellraw・titleraw の成分と successCount（#347）

Java 26.3 / BDS 1.26.66.1。`packages/bridge/src/text.servers.test.ts`（3 回連続で通過）。GameTest の試験用プレイヤー 1 人を置いて測った。コーパスの頻度と成分ごとの扱いは [text-components.md](../../text-components.md)。

- text・translate（`with`・`fallback` 付き）・score（名前、`*`、`@s`、`@p`、偽プレイヤー、値のない名前、ない目的）・selector（一致なしを含む）と、色・16 進の色・太字などの書式、`extra` の深さ 2 を書き換えた `tellraw`・`titleraw title/subtitle/actionbar` は、どれも successCount 1 だった
- successCount は受け取ったプレイヤーの数で、rawtext の中身では変わらない。BE の rawtext に未知のキー（`keybind`、`nbt`・`storage`、部分の `color`）を書いても、空の `rawtext` でも 1。`rawtext` を持たない Java 形式の JSON（`{"text":"x"}`）は 0、対象がいない `tellraw` は失敗した。表示されたかどうかは successCount では区別できない
- Java 26.3 のサーバーは `tellraw @a 12`（数だけのテキスト）と `color:"reset"` のテキストを拒否した（同テストの `uses inputs that Java 26.3 accepts`）
