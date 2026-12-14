# predicate の equipment・effects・entity_scores（#582）

検証: Java 26.3 / BDS 1.26.66.1 と、旧形式の Java 1.20.4。

## 根拠

- [predicate-entity-state](../../../scenarios/datapack/predicate-entity-state.json)：プレイヤー・村人・防具立て・豚・marker を対象に3条件を `execute if/unless predicate` と `predicate=` で観測する。Java と BDS が完全一致（known diff なし）。
- [predicate-item-components](../../../scenarios/datapack/predicate-item-components.json)：`custom_model_data` と `damage`。Java で記録し、[item-nbt.servers.test.ts](../../../packages/runtime-host/src/item-nbt.servers.test.ts) が BDS の GameTest プレイヤーに同じスタックを Script API で持たせ、13 の predicate を同じ正解と比べる。BE の `item` 命令ではこの成分を作れないため、シナリオとしての BE 実行は #180 待ち。
- [predicates.data.test.ts](../../../packages/bridge/src/predicates.data.test.ts)：上の2シナリオを Node の中核でも Java の正解と比べる。
- [predicates-legacy.servers.test.ts](../../../packages/bridge/src/scenario/predicates-legacy.servers.test.ts)：Java 1.20.4 のアイテム `nbt` 8 条件の結果を、中核が変換後の成分で判定した結果と比べる。

## Java の観測

- 空のスロットは個数 0 のスタックとして照合される。`{}`・`count: 0`・`count: {max: 5}` は一致し、`count: {min: 1}`・ID・成分の条件は一致しない。
- marker には、空の条件 `mainhand: {}` も一致しない。
- `predicates.custom_data` は SNBT 文字列と JSON オブジェクトのどちらも受け付け、部分一致になる。NBT の型は区別する（int の 1 は `{n:1b}` に一致しない）。JSON の文字列 `"1b"` は文字列のままで byte の 1 に一致せず、JSON の `true` は byte の 1 に一致する。
- `components.custom_data`・`components.custom_model_data` は完全一致。`custom_model_data` の空リストは省略と同じ。
- `predicates.damage` は、耐久値を持つ未使用の品では 0 として照合し、耐久値のない品には空の条件でも一致しない。
- 無期限の効果の残り時間は -1 で照合される。`{max: 100}` は一致し、`{min: 1}` は一致しない。
- `entity_scores` は、目的変数がない場合と、値がない場合に一致しない。`scores: {}` はエンティティがあれば一致する。上下限の `minecraft:score` が指す保持者に値がなければ 0 になる。
- 1.20.4 のアイテム `nbt` は部分一致。`{CustomModelData:1}` と独自タグは、変換後の `custom_model_data.floats`・`custom_data` での判定と一致した。

## BDS の観測

- `getEffect` は増幅度と残り tick を返し、無期限は -1 だった。`hero_of_the_village` は `village_hero` で読めた。
- オフハンドへの `item replace … stick 3` は入らず、`arrow 3` は入った。
- ビヘイビアーパックの `je2be:marker` には `minecraft:health` があるため、体力の有無だけでは Java の非生物を区別できない。

## 検証範囲の限界

効果の `ambient`・`visible`、`body`・`saddle` スロット、アイテムのタグ、他の成分（`enchantments` など）、JSON の数値を含む `custom_data` は未対応としてレポートに出す。防具立て・ゾンビ・スケルトン・ピグリン・村人以外の、`minecraft:equippable` を持たない Mob の装備は読めない。残る predicate の条件は #914 と #1021。

## 反復検証

2026-12-12、`datapack/predicate-entity-state` の Java と BDS の比較を3回連続で実行し、各回とも成功した（`completeMatch: true`）。
