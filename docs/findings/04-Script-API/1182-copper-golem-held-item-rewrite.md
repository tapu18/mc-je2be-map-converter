# 銅ゴーレムの手持ちの成分の条件を、種類の判定で書き直したときの一致と違い（#1182）

Java 26.3、BDS 1.26.70.3、安定版 `@minecraft/server` 2.11.0 で 2026-12-21 に測った。BDS の試験プレイヤーのため Beta APIs は有効（書き直しとランタイムは安定版の API だけを使う）。

- シナリオ：[copper-golem-held-item](../../../scenarios/tier3/copper-golem-held-item.json)（[記録](../../../scenarios/tier3/copper-golem-held-item.java.json)、[BE 側の実装](../../../scenarios/tier3/copper-golem-held-item.ts)）と [copper-golem-held-item-plain-paper](../../../scenarios/tier3/copper-golem-held-item-plain-paper.json)（[記録](../../../scenarios/tier3/copper-golem-held-item-plain-paper.java.json)）
- 書き直し：`execute if data entity @s equipment.mainhand.components."minecraft:custom_data"{…}` を `execute if function <追加した関数>` に替え、追加した関数を BE 側で `hasitem={item=paper,location=slot.weapon.mainhand}` の成否を返す実装にした。距離と `NoAI` の書き込みは Java の行のまま

## 一致したこと

| 観測 | Java | 書き直しなしの BDS | 書き直した BDS |
| --- | --- | --- | --- |
| 紙を運ぶゴーレムが元の箱から5ブロック以上離れて止まる（`if data entity @s NoAI`） | 止まる | 止まらない | 止まる |
| 納品先の箱に紙が入る | 入らない | 入る | 入らない |
| 止まった個体を素手で右クリックし、プレイヤーの持ち物に `custom_data` の一致する紙がある（`if items … paper[custom_data~{…}]`） | 1 | 0 | 1 |
| 棒を運ぶゴーレム | 止まらず納品 | 止まらず納品 | 止まらず納品 |

最終形のシナリオで、書き直した BDS の照合を5回続けて通った。

## 違い

- 元の箱とは別の箱から、独自データのない紙を運ぶゴーレムは、Java では止まらず納品する。書き直しでは止まり、納品しない（plain-paper のシナリオの `knownDiffs`）。BE では手持ちの成分を読めないため（[#1136](1136-copper-golem.md)）。

## 右クリックの受け渡し

- Java では、止まった個体を素手で右クリックすると、ゴーレムは紙を手から外し、プレイヤーの方へ投げる。プレイヤーの横（z−1）から押した記録では、紙はプレイヤーの約 0.8 ブロック後ろに落ち、投げてから約 10 tick で拾える状態（`PickupDelay` 0）になった。プレイヤーがその前に動くと拾わなかった。
- BDS では、同じ位置から押した3回のうち2回は、15 tick 後には落ちた紙がなく持ち物に入っていた。1回は紙が落ちたまま、押してから 75 tick 後も残った（調べた一時的なテストは残していない）。シナリオは、20 tick 後に落ちている紙の位置へプレイヤーを動かして拾わせる。
