# 積み重なるアイテムの独自データの保存（#981）

Java 26.3 と BDS 1.26.70.3 で確かめた。方式は [ランタイムの構成](../../runtime-architecture.md#積み重なるアイテムの独自データ981)、候補の比較は [#966](966-stackable-item-data.md)。**実クライアントでの見え方は測っていない**（#901）。

| 事実 | 根拠 |
| --- | --- |
| 棒・紙・リンゴの `custom_data` で、`give`・`clear`・`execute if items`・`nbt=`・`data … block`・`item replace … from block` の結果が Java と一致する | `scenarios/datapack/stackable-item-data.json` |
| Java も BE も、`custom_data` のキーの順だけが違うアイテムを同じスタックにまとめる（BE はキーを並べ替えて書くため） | 同上の `*_merged`、`packages/runtime-host/src/lore-data.servers.test.ts` |
| 再起動した後もデータが読め、元の説明（なし・1行・最後が空行・990 文字の行）が変わらない | `lore-data.servers.test.ts` |
| 1 行に入らないデータ（引用符・`\`・日本語・絵文字を含む2,400 文字）を複数の行に分けても、再起動の後に元どおり読める | 同上 |
| データを消したアイテムは、初めからデータのないアイテムと重なる | 同上 |
| 容器の中で ID だけを変えても、説明・`custom_data`・`item_name`・光沢の指定が残る。積み重なるアイテムと重ならないアイテムの間でも同じ | 同上 |
