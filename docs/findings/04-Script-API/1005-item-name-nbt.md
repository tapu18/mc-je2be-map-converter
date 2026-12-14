# 容器・エンティティの `item_name` 読み出し（#1005）

Java 26.3 と BDS 1.26.70.3（`@minecraft/server` 2.11.0）で、チェストの `Items`、プレイヤーの `Inventory`・`SelectedItem`、落ちたアイテムの `Item` を照合した。

- `item replace` でチェストに置いた鉄の剣から、色付きの `item_name` が複合タグとして読めた。チェストを壊した後も、落ちた剣から同じ値が読めた。
- `give` でプレイヤーに渡したダイヤモンドの剣から、文字列の `item_name` が持ち物と手持ちの両方で読めた。
- 両版で `data get` の結果、ストレージに写した値、`execute if data` の一致・不一致が揃った。`custom_name` に指定した別の表示名は、`item_name` の条件に一致しなかった。`nbt=` でもプレイヤーと落ちた剣を選べた。

根拠は [照合シナリオ](../../../scenarios/datapack/item-name-nbt.json) と [Java 26.3 の記録](../../../scenarios/datapack/item-name-nbt.java.json)。BDS で必須観測 18 件がすべて一致した。
