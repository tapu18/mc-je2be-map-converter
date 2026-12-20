# 容器の `Items` に書くアイテムのコンポーネント（#1059）

Java 26.3 と BDS 1.26.70.3 で、見た目や働きのコンポーネントを持つアイテムを `data merge block`・`data modify block … Items append|set`・`setblock …{Items:[…]}`・storage からの `append` で容器に入れ、結果を照合した。

- `custom_data`・16 進色の `custom_name`・`lore`・`enchantment_glint_override`・`tooltip_display`・`unbreakable`・`item_model` を持つ `netherite_nautilus_armor` は、どの書き方でも容器に入った。`custom_data` の読み出しと `if data block`・`if items block` の結果は Java と同じだった。
- `item_name`・`can_break`・`can_place_on`・`damage` を持つ `iron_pickaxe` と、`attribute_modifiers`・`custom_model_data` を持つ `iron_sword` も容器に入り、`item_name`・`damage`・`custom_model_data` の値が Java と一致した。
- 積み重なる `stick` も個数どおりに入り、`custom_data`・`enchantment_glint_override`・`item_name`・`custom_model_data` の値が条件と読み出しで Java と一致した（保存方式は #981）。
- 容器から `item replace … from block` で手に持つと、`nbt=`・`if items entity`・`clear` の `custom_data` と光沢の条件が Java と一致した。

根拠は [照合シナリオ](../../../scenarios/datapack/container-item-components.json) と [Java 26.3 の記録](../../../scenarios/datapack/container-item-components.java.json)。3回とも完全に一致した。容器から取り出したツルハシで実際にブロックを壊す操作は、このシナリオでは試していない。
