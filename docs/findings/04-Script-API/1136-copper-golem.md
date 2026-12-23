# 銅ゴーレムの手持ち・停止・酸化と、絵画の絵柄の変更（#1136）

Java 26.3、BDS 1.26.70.3、安定版 `@minecraft/server` 2.11.0 で 2026-12-21 に測った。

- **Java**：[java.servers.test.ts](../../../poc/copper-golem/java.servers.test.ts) と[結果](../../../poc/copper-golem/results.java.json)
- **BDS**：[bedrock.servers.test.ts](../../../poc/copper-golem/bedrock.servers.test.ts) と[結果](../../../poc/copper-golem/results.bedrock.json)

どちらも、独自データ（`custom_data`）と説明文を付けた紙1枚を蝋引きの銅のチェストに入れ、ゴーレムに普通のチェストへ運ばせた。BDS の紙は、独自データを [#981](981-stackable-item-data-storage.md) の形で説明文に入れている。BDS の読み書きは安定版の API とコマンドで行い、素手のクリックだけは GameTest の試験用プレイヤー（ベータ）で行った。Java のクリックは Carpet の偽プレイヤーで行った。どちらも mob の自然発生を止めて測った。

## 手持ちの読み取りと受け渡し

| 項目 | Java | BDS |
| --- | --- | --- |
| 手持ちの読み取り | `equipment.mainhand` に ID・個数・`custom_data`・説明文がある。元のチェストは空になる | `minecraft:equippable`・`minecraft:inventory`・`minecraft:item` はどれもない。`hasitem`（`slot.weapon.mainhand`）で種類は判定できた |
| `loot spawn … kill` | 測っていない | 出たのは銅インゴットだけで、手持ちの紙は含まれなかった |
| 箱への納品 | `custom_data` と説明文が残る | 説明文に入れた独自データも残る |
| 止めた個体を素手で右クリック | 手持ちが空になり、紙はプレイヤーの持ち物に入る。`custom_data` は残る | 手持ちが空になり、紙は落下アイテムかプレイヤーの持ち物にある。独自データは残る |

BDS では、取り出しを始めると `minecraft:chest_interaction` が `take` になり、59 tick 後に元のチェストが空になった。同じ tick に `hasitem` が成立し、その次の tick に `take` が終わった。

## 停止（`NoAI` の代わり）

| 止めた時点 | Java の `NoAI: true` | BDS |
| --- | --- | --- |
| 元のチェストから5ブロック以上離れて運んでいる間 | 200 tick 後も位置が変わらず、紙を持ったまま | `minecraft:movement` の現在値を 0 にする、鈍足（強さ 255）を付ける、毎 tick 元の位置へ `teleport` する、のどれでも 120 tick の間 0.01 ブロックも動かず、紙を持ったまま |
| 納品先のチェストの前 | 立ち止まって 20 tick の時点で止めると、紙を持ったまま納品しない | `chest_interaction` が `put` になった時点で止めても、3つの方法とも納品を終える |

- `movement` 0 と鈍足で止めた個体は、再起動した後も 400 tick の間動かず、手持ちの種類と酸化の段階も残った。何もしない個体は再起動の前も後も歩いた。何もしない個体が 400 tick 以上立ち止まることがあるため、テストはそれが歩くまで（最長 2,400 tick）見る（[#1189](1189-copper-golem-stuck-and-idle.md)）。
- `teleport` で止めた個体の再起動後は測っていない。

## 酸化（`weather_state`）

| 項目 | Java | BDS |
| --- | --- | --- |
| 段階の名前 | `unaffected`・`exposed`・`weathered`・`oxidized` | プロパティ `minecraft:oxidation_level` の `unoxidized`・`exposed`・`weathered`・`oxidized` |
| 書き込み | `data modify … weather_state set value` が成功する | 安定版の `setProperty` で書ける。同じ tick に読むと書く前の値のままで、2 tick 後には新しい値だった |
| 不正な値 | 命令は成功し、`unaffected` になる | 例外になる |
| `oxidized` にした後 | 6,000 tick 以内に像（`oxidized_copper_golem_statue`）になって消え、手持ちを落とす。`NoAI` で止めていても同じ（足元が空気のとき。チェストの上では像にならない。[#1292](1292-copper-golem-statue-block.md)） | `setProperty` だけでは像にならない（8体とも）。イベント `minecraft:maximum_oxidation` も起こすと、止めた個体も像になって消え、手持ちを落とす |

BDS で像になるまでの時間は個体ごとに違う。記録用のテストとは別に、手元の一時的な診断で、イベントを起こした 114 体を調べた。止めた個体と歩ける個体、箱を使っている間・運ぶ途中・箱のない囲いを混ぜ、114 体とも 1〜793 tick で像になった。ただし、テストを直す前の記録で 1 体だけ、1,600 tick たっても像にならなかった。同じ手順の 18 回では再現せず、原因は分かっていない。

Java も個体ごとに違う。同じく一時的な診断で、箱から紙を取った 64 体を `oxidized` にすると、21〜1,197 tick（21 tick おきに確認）で全部が像になり、全部が紙を落とした。紙は落ちてから 6,000 tick で消えるので、像になった後すぐに読む必要がある。箱から取った手持ちの `drop_chances` は 2.0 だった。`summon` の `equipment` で紙を持たせ、`drop_chances` を書かなかった 64 体は、像になっても1体も紙を落とさなかった。

## 絵画の絵柄の変更

Java で、壁の看板2段の上に掛けた 1×1 の絵画の `variant` を 1×2 の絵柄に書き換え、`tp @s ~ ~-2 ~` を実行した。

- `variant` を書くと中心が 0.5 ブロック上がり、絵画の基準のブロック（`block_pos`）は変わらない。
- `tp` の後は基準のブロックが1段下がった。看板と重なる位置だが、200 tick 後も残っていた。

## 実際のマップ

#901 の対象マップの、作業用コピーの関数と構造物テンプレートを読んで確かめた。BDS での通しの確認はしていない。

- 紙を持つゴーレムの判定は1行で、元のチェストは関数が中身を消してから紙1枚だけを入れる。ほかの種類のアイテムを入れる関数はない。
- 絵画の `variant` を条件に使う関数はない。
- ただし色ガラス7か所に絵画が1枚ずつあり、`variant` の変更と `tp` の対象はそのうち2枚である。別の部屋の仕掛けも色ガラスの付いた7か所の高さを合わせるもので、正解で高さが違うのは同じ2色の2か所だった。

## 測っていないこと

- 実クライアントの見た目と、クリックの操作感
- 止めた個体の押し出し・落下・水流。Java の `NoAI` との違い
- 銅ゴーレム以外の mob を同じ方法で止めたときの、攻撃などの行動
- BDS で絵画の絵柄を替える方法
