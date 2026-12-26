# `summon` の `Item` にある旧形式の `tag`（#1606）

Java 1.20.4・1.20.5・26.3 と BDS 1.26.71.1 で 2026-12-26 に測った。

## Java 1.20.5 が直す形

1.20.4 で落下アイテムを召喚したワールドを 1.20.5 で開き、`Item` を読んだ。変換器が直した NBT を同じ 1.20.5 で召喚した結果と、次の 2 点を除いて一致する（[versioned-grammar-item-tags.servers.test.ts](../../../packages/bridge/src/versioned-grammar-item-tags.servers.test.ts)、18 件）。

| 1.20.4 の `tag` | 1.20.5 で開いた後 | 変換器 |
| --- | --- | --- |
| 空の `CanDestroy`・`CanPlaceOn` | `predicates:[{}]`（条件なし） | 何も付けない |
| 空の `Enchantments` | `enchantment_glint_override` | 何も付けない |
| `HideFlags` の 2（属性を隠す） | 中身のない `attribute_modifiers` | 何も付けない（ツールチップだけの差） |

- `title` か `author` のない `written_book` は、ページごと失われる。両方があってページのない本は残る。
- `Count` がないか 0 のアイテムは、1.20.4 で召喚してもエンティティが残らない。`count` と書いても同じ。額縁は空のまま残る。

## 拾った道具

1.20.4 のサーバーに入れる試験プレイヤーがないため、1.20.4 の関数が召喚したワールドを Java 26.3 で開き、Carpet の偽プレイヤーに拾わせた。BE は、同じ関数を変換したワールドで擬似プレイヤーに拾わせた（[summoned-item-tags.servers.test.ts](../../../packages/runtime-host/src/summoned-item-tags.servers.test.ts)）。

- 個数・名前・説明・壊れない・壊せるブロック・置けるブロック・本のページが、次の 1 点を除いて一致した。
- アドベンチャーで、`CanDestroy:["minecraft:stone","glass"]` のつるはしは石とガラスを壊せ、丸石を壊せない。`CanPlaceOn:["minecraft:emerald_block"]` のブロックは、その上にだけ置ける。両エディションで同じ。
- **BE では、`stone` を壊せる道具が花崗岩も壊せる。** `setCanDestroy(["minecraft:stone"])` の後の `getCanDestroy()` は、昔 ID を共有していた花崗岩・閃緑岩・安山岩とその磨いたものも返す。Java では花崗岩を壊せない。
- ページのある本は両エディションで同じページになる。

落下アイテムと額縁の `Item` を、`nbt=` と `data` で読んだ結果はシナリオ [`convert/legacy-summon-items`](../../../scenarios/convert/legacy-summon-items.json)（17 項目）で一致した。
