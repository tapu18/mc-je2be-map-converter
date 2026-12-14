# predicate の slots・type_specific・fluid・旧アイテム tag など（#914）

検証: Java 26.3（Carpet の試験プレイヤー）/ BDS 1.26.70.3 と、旧形式の Java 1.20.4・1.21・1.21.11。

## 根拠

- [predicate-player-state](../../../scenarios/datapack/predicate-player-state.json)：`slots`、`type_specific/player` の `gamemode`・`level`・`looking_at`、`nbt` の `XpLevel` と `enchantment_glint_override`。
- [predicate-entity-fields](../../../scenarios/datapack/predicate-entity-fields.json)：`text_display` の `text`、`PickupDelay`、エンティティの種類のタグ、装備の `custom_name`。
- [predicate-location-state](../../../scenarios/datapack/predicate-location-state.json)：`fluid`、整数でない offset、`int_value_check`、`time_check`。
- 上の3本は Java と BDS が完全一致（known diff なし）。[predicates.data.test.ts](../../../packages/bridge/src/predicates.data.test.ts) が Node の中核でも同じ正解と比べる。
- [execute-on.servers.test.ts](../../../packages/runtime-host/src/execute-on.servers.test.ts)：`vehicle`・`passenger` を Java と BDS で比べる。
- [predicates-legacy.servers.test.ts](../../../packages/bridge/src/scenario/predicates-legacy.servers.test.ts)：1.20.4 の `Item.tag`・`display.Name` と、1.20.4・1.21・1.21.11 の `fluid`・offset・`value_check`・`time_check`。[item-nbt.servers.test.ts](../../../packages/runtime-host/src/item-nbt.servers.test.ts) が、BDS の落下アイテムとプレイヤーの持ち物で同じ条件を判定する。

## Java の観測

- `slots` は範囲のどれかのスロットが条件を満たせば一致する。空のスロットは `{}`・`count: 0` に一致する。`container.*` は防具を含まず、プレイヤーの `container.40` と防具立ての `container.0` は `{}` にも一致しない。`slots: {}` はプレイヤーに一致する。`player.cursor` は空なら `{}` に一致する。
- `looking_at` は視線上で最も近いエンティティだけを調べる。奥にいる対象には一致しない。marker は遮らない。間のガラスは遮り、クモの巣・水・視線より低いハーフブロックは遮らない。
- `type_specific` は、プレイヤー以外には `{}` も一致しない。`gamemode: []` はどのプレイヤーにも一致しない。
- `fluids: "minecraft:water"` は水源だけ、`minecraft:flowing_water` は流れだけ、`#minecraft:water` は両方に一致する。水没したハーフブロックは水源、液体のない位置は `minecraft:empty`。
- 項目の名前が版に合わないと無視される。1.21 以降の `fluid: {fluid: "water"}`・`{tag: "water"}` と、1.20.4 の `{fluids: "water"}` は、液体のない位置にも一致した。アイテムの条件で `predicates` の外に書いた `custom_data` も、1.20.6・1.21.11・26.3 で無視された。
- `location_check` の offset は 0 の方向に切り捨てる（0.6 → 0、1.99 → 1、-0.5 → 0、-1.5 → -1）。4つの版で同じ。
- `value_check` は 26.3 で `int_value_check`・`float_value_check` に分かれ、`range` は `test` に変わった。
- `nbt` の中の `custom_name` は、保存時に正規化された形と比べる。リストで書いた名前は、同じ名前のアイテムにも一致しない。`components` の `custom_name` は一致する。
- 1.20.4 の `display.Name` は文字列の比較で、キーの順が違う JSON は一致しない。`tag: {}` は、tag のあるアイテムにだけ一致する。

## BDS の観測

- `getEntitiesFromRay`（ブロックを無視）の最も近いものと、その目までの `getBlockFromRay`（液体と通過できるブロックを除く）の組で、上の `looking_at` の全配置が Java と一致した。
- `setblock` で置いた水源は、60 tick 待っても隣の空きに流れなかった。

## 実マップでの受理数

2026-12-14、調査用マップの predicate 定義 195 ファイルの受理は 110 → 174 件、進捗 684 ファイルは 644 → 673 件になった（`readPredicate` と `readAdvancementDefinition` の静的な判定）。残りの理由と件数は #1021。

## 検証範囲の限界

- 名前は BE での見た目（書式コード付きの `nameTag`）で比べる。見た目が同じで JSON の違う名前は、Java と違って一致する。
- 1.20.4 以前の `Inventory` の `tag` は、その版の試験プレイヤーがないため Java と比べていない。`Item` の結果と同じになることを BDS で確かめた。
- 積み重なるアイテムの `custom_data`・`custom_model_data` は BE で保持できない（#966）。
- `player.cursor` に物がある場合、100 ブロック以上離れた対象、スペクテイターが視線上にいる場合は比べていない。

## 反復検証

2026-12-14、次の比較とテストを3回連続で実行し、各回とも成功した。

- Java と BDS の比較（各回すべて `completeMatch: true`）：`datapack/predicate-player-state`・`predicate-entity-fields`・`predicate-location-state`・`predicate-entity-state`・`predicates`・`player-item-selectors`
- 実機テスト：`predicates-legacy.servers.test.ts`（旧版の Java との照合）、`item-nbt.servers.test.ts`、`execute-on.servers.test.ts`
