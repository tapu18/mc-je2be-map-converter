# 作品の版と有効パックで記録したシナリオの BE 照合（#1448）

2026-12-25、Java 1.20.4 と固定版（Java 26.3・BDS 1.26.71.1）で実測した。

## 改名されたブロック

1.20.4 のワールドの `minecraft:chain` を変換して BDS で読み、Geyser の対応表で Java の名前に戻すと `minecraft:iron_chain` になる。名前を直さずに比べると、軸も `waterlogged` も同じなのに差分になった。

| 位置 | 1.20.4 の記録 | BE から戻した値 |
| --- | --- | --- |
| 変換前に置いたブロック | `minecraft:chain[axis=x,waterlogged=false]` | `minecraft:iron_chain[axis=x,waterlogged=false]` |
| 変換前に置いたブロック | `minecraft:chain[axis=y,waterlogged=false]` | `minecraft:iron_chain[axis=y,waterlogged=false]` |

- 1.20.4 と 26.3 の `blocks.json`（データ生成）を比べると、26.3 にない名前は `minecraft:chain` だけ。状態の構成が違うのは `note_block`（`instrument` の値が増えた）と `trial_spawner`（`ominous` が増えた）の 2 つ
- 照合のときに記録の名前を今の名前へ直すと、変換前に置いたブロックも、関数とコマンドブロックが `setblock` で置いたブロックも一致した（シナリオ [convert/renamed-block-1-20-4](../../../scenarios/convert/renamed-block-1-20-4.json)）

## 状態を省いた旧名のブロック

1.20.4 のコマンドブロックの `setblock 16 -58 10 minecraft:chain[axis=x]` は、変換で「ブロックの状態を BE に対応させられない（minecraft:iron_chain、incomplete-state）」になり、BDS では空気のままだった。同じ文に `waterlogged=false` を足すと置かれた。関数の `chain[axis=z]` も同じ結果だった。シナリオでは状態をすべて書いている。

## 旧形式のアイテムと有効パック

シナリオ [tier3/legacy-item-key](../../../scenarios/tier3/legacy-item-key.json) は、`bundle` と `update_1_21` を有効にした 1.20.4 で、アイテムの `Count:3b` と `tag` を条件に `tuff_bricks` を置く。記録は `#key` が 1、`#none` が 0。鍵の印をエンティティのタグに移し、数える関数を BE 側の実装に替えたワールドの BDS の結果は、これと一致した。Java のコマンドだけで書き直した場合も一致した（[実機テスト](../../../packages/bridge/src/tier3-source-version.servers.test.ts)）。
