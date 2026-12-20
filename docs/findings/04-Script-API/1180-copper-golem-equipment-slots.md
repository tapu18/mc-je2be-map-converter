# 銅ゴーレムの装備スロットを hasitem と replaceitem で読み書きする（#1180）

BDS 1.26.70.3、安定版 `@minecraft/server` 2.11.0 で 2026-12-21 に測った。[equipment.servers.test.ts](../../../poc/copper-golem/equipment.servers.test.ts) を 3 回流し、3 回とも[結果](../../../poc/copper-golem/results.equipment.json)と一致した。

近くに箱のない場所に銅ゴーレムを 1 体出し、`minecraft:movement` を 0 にして測った。

| 操作 | 結果 |
| --- | --- |
| `getComponent("minecraft:equippable")` | ない（[#1136](1136-copper-golem.md) と同じ） |
| 空のメインハンドに `replaceitem … slot.weapon.mainhand 0 keep air` | 成功件数 1 |
| `replaceitem … slot.weapon.mainhand 0 paper 3` | 成功件数 1。`hasitem` は `paper` と `quantity=3` で成立し、`stick` と `quantity=4..` では成立しない |
| 紙を持たせた後の `keep air`・`keep stick 1` | どちらも成功件数 0。`hasitem` の `paper`・`quantity=3` は成立したまま |
| `slot.weapon.offhand` に紙、`slot.armor.head` にくり抜かれたカボチャ | どちらも成功件数 1 で、`hasitem` が成立する |
| `replaceitem … slot.weapon.mainhand 0 air` | 成功件数 1。その後 `hasitem` は成立せず、`keep air` は成功件数 1 |
| 紙を持たせて 20 tick 後 | `hasitem` は成立したまま |

防具立て・ゾンビなどで #382 が確かめた振る舞い（[記録](../38-エンティティの装備-インベントリ-アイテムの-NBT-382/01-エンティティの装備-インベントリ-アイテムの-NBT-382.md)）と同じだったため、ランタイムは銅ゴーレムの装備も同じ方法で読み書きする。読めるのはスロットのアイテムの種類と個数だけで、`custom_data` などの成分は読めない。
