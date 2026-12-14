# 進捗のトーテム・耐久・ブロック使用のトリガー（#897）

Java 26.3（Fabric Carpet）と BDS 1.26.70.3 で測定した。根拠は[比較テスト](../../../packages/runtime-host/src/advancement-item-use.servers.test.ts)、[シナリオ定義](../../../packages/bridge/src/scenario/runtime-host/advancement-item-use.ts)、[Java の正解データ](../../../packages/runtime-host/src/advancement-item-use.java.json)。17 の進捗を 18 の試行それぞれで観測した。Java で記録できる 14 の進捗は、両手にトーテムを持つ試行を除いて Java と BDS で達成の組が一致した。

## Java の観測

- `used_totem` は、両手にトーテムを持つと利き手のトーテムを使い、そのアイテムで条件を調べる。
- `item_durability_changed` のアイテム条件は、消耗する前のアイテムを見る（新品の剣で攻撃すると `damage` 0 の条件に一致した）。`durability` は消耗した後の残り（最大 250 の剣で 249）、`delta` は負の変化量（-1）。`item replace` で消耗した同じ道具に置き換えても達成しない。
- `item_used_on_block` の `location_check` は、使った後のブロックを見る（土をクワで耕すと `farmland` に一致した）。最後の1個を置いても、`match_tool` は使う前のアイテムに一致する。
- 土を持ってエンダーチェストを開く操作は `default_block_use` になり、`item_used_on_block` にはならない。
- 棒を持って全ブロックの既定状態を操作すると、208 種が `default_block_use`、11 種が `item_used_on_block` になった（[記録](../../../packages/core/src/features/advancement/block-use.java.json)）。ボタンと壁の看板は照準が当たらず、ケーキ・ジュークボックス・リスポーンアンカーは既定状態や満腹のため、この記録では判定できていない。
- 26.3 の `location` は条件を1つだけ受け付ける。複数の条件を配列で書くと読み込みに失敗し、`all_of` で書くと読める。
- 参加から 60 tick の間に与えた `damage` は「invulnerable」と返って効かなかった。61 tick 待つと効いた。
- Carpet の擬似プレイヤーの操作では `any_block_use` が一度も達成しなかった。同じ操作で `default_block_use` と `item_used_on_block` は達成した。

## BDS の観測

通知の順序、釣り竿・弓、素手の操作、剣が壊れる操作は、比較テストとは別に、イベントを記録する一時的なスクリプトで1回ずつ測った（リポジトリにはない）。

- トーテムの発動は `entityHeal` が原因 `TotemOfUndying` で通知する。before イベントではトーテムが手に残り、after イベントでは消えている。両手に持つとオフハンドのトーテムを使う。
- 耐久の変化を知らせるイベントは、固定版の型定義（2.11.0 と 2.13.0-beta）にない。利き手の道具が消耗すると、`playerInventoryItemChange` が消耗の前後のスタックを通知する。攻撃・ブロック破壊・ブロックへの使用・釣り竿・弓のどれでも、`entityHitEntity`・`playerBreakBlock`・`playerInteractWithBlock`・`itemUse`・`itemReleaseUse` が同じ tick の先に届いた。スクリプトで消耗した道具に置き換えた場合も `playerInventoryItemChange` は届くが、これらの操作の通知はない。
- 損傷 59 の木の剣で攻撃すると剣が消え、変更後のスタックは空になった。
- `playerInteractWithBlock` の after イベントは成功した操作だけを通知する。石に棒やリンゴを使っても届かない。クワで耕した後の `block` は `farmland`、土をエンダーチェストに使った場合は使う前後のアイテムが同じだった。
- GameTest の `interactWithBlock`・`interact` は、素手の操作で `playerInteractWithBlock` を通知しなかった。

## 実装の近似

- 耐久は、同じ tick に本人の操作の通知があり、選択中のスロットの同じ種類の道具の損傷が増えたときに評価する。防具とオフハンドの消耗は検知しない。
- BE は「ブロックを使ったか、アイテムを使ったか」を通知しない。スニーク中、アイテムが変化した、上の記録から作った一覧にないブロック、のどれかなら `item_used_on_block`、それ以外は `default_block_use` とする。
- `any_block_use` は両方の場合に評価する。

## 配布マップ20本の受理数

進捗 684 ファイルを `readAdvancementDefinition` に通して数えた。`DP_ADVANCEMENT_TRIGGER` に当たる基準は、この変更の前が 70 件、後が 63 件。`この家には玄関がない` は、11 ファイルすべてを前から受理していて 0 件だった。

| この Issue の範囲だった基準 | 件数 | 結果 |
| --- | ---: | --- |
| `used_totem` | 3 | 実装した |
| `item_durability_changed` | 2 | 実装した |
| `item_used_on_block` | 1 | 実装した。対象が積み重なるスポーンエッグの `custom_model_data` のため、成分を保存できず達成しない（#966） |
| `any_block_use` | 1 | 実装した |
| `villager_trade` | 2 | 未対応。取引を知らせるイベントが型定義になく、擬似プレイヤー（GameTest の `SimulatedPlayer`）の型定義に取引画面の操作もない。対象の取引は `data modify` で `Offers` に足すもので、これも移せていない |
| `summoned_entity` | 1 | 未対応。バニラの進捗の上書きで報酬の関数がなく、達成しても動きが変わらない |
| `entity_hurt_player`・`player_hurt_entity` の `damage` の量と種類のタグ | 2 | 未対応。独自のダメージ種類を使う `damage` 命令（#962）でしか満たされない |

残りの 58 件は predicate の条件（#914）、`XpLevel`（#492）、`custom_name`（#895）による。

## 検証範囲の限界

- `any_block_use` の Java の結果は記録していない。テストでは他の2つのトリガーから期待値を作った（推定）。
- 素手の操作とスニーク中の操作は BDS で比べていない。
- 弓と釣り竿は通知の順だけを確かめ、Java とは比べていない。
