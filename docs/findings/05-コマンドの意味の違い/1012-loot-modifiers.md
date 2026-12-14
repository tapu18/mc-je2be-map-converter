# ルートテーブルの本・耐久値・エンチャント（#1012）

Java 26.3 および 1.20.4 と BDS 1.26.70.3 で確認した。対象は `loot … loot <table>`。

- `scenarios/datapack/loot.json` の Java 26.3 の記録では、本のページの追記・挿入後も署名済みの本が渡り、`set_enchantments` は普通の本をエンチャント済みの本にした。鉄の剣に `set_damage` で残り耐久率 0.5 を指定すると、損傷値が 125 になった。モデルの文字列リストへ 2 回追記した結果も条件で確認した。BDS のシナリオは同じスコアに一致した。
- `packages/runtime-host/src/item-command.servers.test.ts` の「matches Java … loot book pages and item components in BDS」は、Java のチェストの保存データと変換後の BDS 上のアイテムを照合する。Java 1.20.4 では別々の `set_nbt` でページと題・著者を書き込んだ。剣では `Enchantments`、`Damage`、`display.Name`、`display.Lore` を書き込んだ。
- `apply_bonus`、`explosion_decay`、`enchanted_count_increase` を個数 3 の石炭にかけても、同じシナリオの `loot … loot` では個数 3 のままだった。
- BDS の署名済みの本は、題が UTF-8 で 16 バイト、ページが 256 バイトまで。長い日本語のページはそのままでは収まらない。変換器で同じ配布ワールドを変換すると、`この家には玄関がない` の `DP_LOOT_TABLE` は変更前（`4437feb`）の 7 件から 0 件に減った。ページ分割、色、クリック操作などの差は `DP_ITEM_APPEARANCE` と `DP_ITEM_EFFECT` に出る。

## BE の付与上限

BDS の `EnchantmentTypes.getAll()` から種類と最大レベルを取得し、アイテムごとに新しい `ItemStack` を作って `ItemEnchantableComponent.canAddEnchantment` にレベル 1 を渡した。エンチャント済みの本では、各ペアの片方を付けてからもう片方を追加できるかを確認した。測定した種類・アイテムごとの適合・排他の表は `packages/core/src/features/item/enchantments.ts` にある。例えば鉄の剣に効率強化は付けられず、エンチャント済みの本にも複数のダメージ増加系を同時に保持できない。

## 乱数エンチャントの標本

Java 26.3 で、各条件のルートテーブルを 27 ロールの単一アイテムプールにした。空にしたチェストに `loot replace block … container.0 loot probe:<表>` を実行し、各スロットの `Items[{Slot:<番号>b}].components` を個別に取得した。各条件 3 回で 81 個。範囲はこの標本で観測した値。

| 修飾子と入力 | 1 個に付いた種類数 | 観測事項 |
| --- | ---: | --- |
| `enchant_randomly`、鉄の剣、既定候補または `#minecraft:on_random_loot` | 1 | ダメージ増加 1〜5、範囲ダメージ増加 1〜3 など |
| 同、鉄の剣、効率強化だけを候補 | 0 | 81 個ともエンチャントなし |
| 同、鉄の剣、効率強化・ダメージ増加を候補、`only_compatible:false` | 1 | どちらもレベル 1〜5 |
| 同、本、`#minecraft:on_random_loot` | 1 | 81 個ともエンチャント済みの本になった |
| `enchant_with_levels`、ダイヤの剣、`#minecraft:on_random_loot`、入力 0 / 5 / 30 | 1〜2 / 1〜3 / 1〜4 | 入力 0 と 5 でレベル 1、入力 30 でレベル 1〜5 |
| 同、本、`#minecraft:on_random_loot`、入力 30 | 1〜4 | 81 個ともエンチャント済みの本になった |

標本で付いた範囲ダメージ増加は、BDS の `ItemEnchantableComponent` が持つエンチャントに含まれなかった。固定エンチャントは、BDS が許す種類・上限・組み合わせへ変換する。乱数の 2 修飾子は、Java での候補とレベル分布の再現が必要なため、#1012 では警告付きで省く。後続は #1040。
