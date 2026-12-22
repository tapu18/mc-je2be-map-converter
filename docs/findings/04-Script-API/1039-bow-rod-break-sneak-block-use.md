# 弓・釣り竿・剣の破壊・スニーク中のブロック使用の進捗（#1039）

[#897](897-totem-durability-and-block-use.md) で比較テストの外に残っていた操作を、Java 26.3（Fabric Carpet）と BDS 1.26.70.3 の比較に加えた。根拠は[比較テスト](../../../packages/runtime-host/src/advancement-item-use.servers.test.ts)、[試行の定義](../../../packages/bridge/src/scenario/runtime-host/advancement-item-use.ts)、[Java の正解データ](../../../packages/runtime-host/src/advancement-item-use.java.json)。

| 試行 | 操作 | Java で達成した基準 | BDS |
| --- | --- | --- | --- |
| `attack_break` | 残り耐久1の鉄の剣で豚を攻撃（Java は損傷 249、BDS は最大耐久 − 1） | `wear_any`・`wear_left`・`wear_delta` | 一致 |
| `bow` | 新品の弓を 20 tick 引いて放す（矢はオフハンド） | `wear_any`・`wear_new`・`wear_delta` | 一致 |
| `rod` | 新品の釣り竿を投げ、20 tick 後に地面から巻き取る | `wear_any`・`wear_new`・`wear_left` | `wear_any`・`wear_new` |
| `sneak_dirt_table` | スニーク中に土2個を作業台に使う | `used_any` | 一致 |
| `sneak_dirt_chest` | スニーク中に土2個をエンダーチェストに使う | `used_any` | 一致 |

- Java は剣が壊れる攻撃でも `item_durability_changed` を通知し、`durability` は 100 以下、`delta` は -1 だった（`wear_left_249` は不一致）。BDS では変更後のスタックが空になる通知を、残り0・変化量 -1 として読んで一致した。
- 釣り竿を地面から巻き取ると、Java は `delta` -1 の条件（`wear_delta`）に一致せず、残り 100 以下（`wear_left`）に一致した。BDS は `wear_left` に一致しなかった。BDS の釣り竿の最大耐久が Java の 64 より大きいため（BDS の値はこのテストでは記録していない）。差は `itemUseDiffs` に記録した。
- スニーク中にブロックへ土を使うと、Java は作業台でもエンダーチェストでも `item_used_on_block` だけになり、`default_block_use` にはならなかった。BDS の `isSneaking` を立てた擬似プレイヤーでも同じ組になった。

## 検証範囲の限界

- `any_block_use` は引き続き Java で記録できていない（Carpet の擬似プレイヤーでは達成しない）。BDS の期待値は、他の2つの基準のどちらかが達成し、使ったブロックと手のスタックで条件を調べる、として作った（推定）。
- 素手のブロック操作は BDS の擬似プレイヤーで通知されないため、イベント境界の単体テスト（[advancement-triggers.test.ts](../../../packages/runtime-host/src/advancement-triggers.test.ts)）で押さえた。実機では比べていない。
