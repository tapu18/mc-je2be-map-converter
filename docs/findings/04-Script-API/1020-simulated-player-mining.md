# 擬似プレイヤーの採掘にかかる tick（#1020）

BDS 1.26.70.3 で、`SimulatedPlayer.breakBlock` に鉄のツルハシで石を1個掘らせて測定した。通常の条件は[比較テスト](../../../packages/runtime-host/src/advancement-item-use.servers.test.ts)の `mine` で毎回観測する。ほかの条件は一時的なスクリプトで測った（リポジトリにはない）。

| 条件 | 壊れるまでの tick |
| --- | ---: |
| 地面に立つ | 9 |
| 浮遊の効果で宙に浮いている | 39 |
| 採掘疲労 I（開始の4 tick 後に付与） | 19 |
| 道具を持たない | 151 |

- `breakBlock` の戻り値はどの条件でも `true` だった。戻り値だけでは、採掘がいつ終わるかはわからない。
- 地面に立つ場合は、次のどれでも 9 tick のままだった：1 tick あたり 60〜200 ms の遅れ、採掘中の 0.5 秒と 1.5 秒の停止、CPU 1個での実行（45回）、CPU 2個と空ループ6本での実行（変換済みランタイム入り、25回）、サーバーの主スレッド以外を低い優先度にした実行（14回）。
- 採掘中の次の操作でも 9 tick のままだった：ダメージ、向きの変更、6 ブロック離れた位置へのテレポート、目の前への豚の召喚、ほかのスロットへのアイテムの追加、同じブロックの置き直し。
- 道具で壊した場合の `playerBreakBlock` と、道具の消耗を示す `playerInventoryItemChange` は、上のどの測定でもこの順に同じ tick で届いた。
- `ItemStack` を変数に残さずに `getItem(0).getComponent("minecraft:durability").damage` と読むと `Failed to get property 'damage'` で失敗した。スタックを変数に残すと読めた。
