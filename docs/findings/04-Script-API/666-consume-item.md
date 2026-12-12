# 消費進捗のアイテムと完了通知（#666）

[実機比較テスト](../../../packages/runtime-host/src/consume-item.servers.test.ts) は、Java 26.3（Fabric Carpet）の自然達成による報酬スコアと、BDS 1.26.66.1 の変換パックによる報酬スコアを比較する。BDS のパックは `@minecraft/server` 2.11.0 を使用し、入力は GameTest の擬似プレイヤーに持たせたアイテムを使う。各試行で使用開始・完了・解放の通知と、試行後の手持ちを記録する。

| 操作 | BDS の通知 | 試行後の手持ち |
| --- | --- | --- |
| パン、ビートルート、クッキー、熱帯魚、金のリンゴを食べる | `itemStartUse` → `itemCompleteUse` | 空 |
| 蜂蜜入りの瓶、ポーションを飲む | `itemStartUse` → `itemCompleteUse` | ガラス瓶 |
| 牛乳を飲む | `itemStartUse` → `itemCompleteUse` | バケツ |
| ビートルートスープ、キノコシチュー、怪しげなシチューを食べる | `itemStartUse` → `itemCompleteUse` | ボウル |
| 弓を引いて放つ、トライデントを投げる、望遠鏡を覗いて離す | `itemStartUse` → `itemReleaseUse` | 弓・望遠鏡は残り、トライデントは空 |
| クロスボウを装填する | `itemStartUse` → `itemCompleteUse` | クロスボウ |

完了通知のスタックは、容器に置き換わる飲食物でも元のアイテム ID を持っていた。イベントのスタックで `getComponent("minecraft:food")` を呼ぶと、リンゴではコンポーネントを取得できたが、パンや蜂蜜入りの瓶では取得できなかった。クロスボウは消費なしで完了通知を出すため、変換とランタイムで同じバニラアイテム ID の集合を使う。

Java 26.3 の生成レポート `reports/minecraft/components/item/` で、既定の `minecraft:consumable` が付く 43 ID を抽出した。BDS では 43 種類すべてで元の ID を持つ `itemCompleteUse` が届き、手持ちが空か容器に変わり、アイテム省略の基準が達成された。表の代表 11 種類では、ID 指定と `item` 省略の両方の報酬スコアが Java と一致した。弓・クロスボウ・トライデント・望遠鏡では、両版とも報酬スコアは 0 だった。

Java では `consumable` を付与した棒を消費すると、棒の ID 指定と `item` 省略の両方の進捗が達成された。BDS の通常の棒では消費も達成も起こらなかった。明示した ID を消費対象として再現できない基準は、変換レポートに未対応として出る。ID を指定しない基準は、対応するバニラの消費に限って達成する近似として出る。アイテム条件の `components`、`predicates`、`nbt` の評価は段階 2 の範囲。
