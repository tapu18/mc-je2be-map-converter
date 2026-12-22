# 飾り壺の中身・容器の鍵・`LootTable`（#1006）

Java 26.3（Fabric Carpet）と BDS 1.26.70.3、`@minecraft/server` 2.11.0 で 2026-12-14 に測った。

根拠の欄の意味は次のとおり。

- **Java**：[java.servers.test.ts](../../../poc/block-nbt-keys/java.servers.test.ts) と[結果](../../../poc/block-nbt-keys/results.java.json)
- **BDS**：[bedrock.servers.test.ts](../../../poc/block-nbt-keys/bedrock.servers.test.ts) と[結果](../../../poc/block-nbt-keys/results.bedrock.json)。GameTest の擬似プレイヤーを使う
- **クライアント**：[client.ts](../../../poc/block-nbt-keys/client.ts) と[結果](../../../poc/block-nbt-keys/results.client.json)。接続クライアント（bedrock-protocol 3.62.0）で手元で測った。CI では流さない
- **手元**：一度だけ測り、試験には入れていない

Java と BDS の試験は、結果を固定してから3回とも一致した。クライアントは4回続けて一致した。

## まとめ

| キー | BE での手段 | 再現できない点 |
| --- | --- | --- |
| 飾り壺の `item` | 読む：壺を離れた場所へ複製して壊し、落ちたアイテムを見る。同じ tick の中で終わり、元の壺は変わらない | 直接書く手段がない |
| 容器の `lock` | `beforeEvents.playerInteractWithBlock` で持ち物を調べ、違えばキャンセルする | BE の容器に鍵の機能はない。鍵の値はパックが持つ |
| `LootTable` | `loot insert` かルートテーブルの評価で、その場で中身を入れる。変換時に NBT で書けば、BE も初回に展開する | 置いてある容器の `LootTable` をスクリプトから読み書きできない |

## 飾り壺の `item`

Java の規則：

| 操作 | 結果 | 根拠 |
| --- | --- | --- |
| 空の壺 | `item` キーがない | Java |
| アイテムを持って右クリック | 1個だけ入り、`item.components` を条件で読める | Java |
| 違うアイテム | 入らない。同じアイテムなら1個ずつ増える | Java |
| 素手 | 何も変わらない | Java |
| `data modify … item set`、`item replace block … container.0` | 中身が入れ替わる | Java |
| 壊す、下にホッパーを置く | 中身が出る | Java |

BE で読む：

- 壺に `minecraft:inventory` 部品はない。`getItemStack(1, true)` は説明に `(+DATA)` が付くだけで中身は見えず、`generateLootFromBlock` は壺しか返さない（BDS）。
- **`clone` で別の場所に複製し、`setblock … air destroy` で壊すと、中身が同じ tick のうちにアイテムエンティティとして現れる。** 読んだ後に消せる。元の壺は変わらず、何度読んでも同じ結果になる（BDS）。
- 個数・名前・説明・動的プロパティが残る。剣に付けた動的プロパティも読めた（BDS）。
- `doTileDrops` が無効でも中身は落ち、壺だけが落ちない（BDS）。
- 1回の読み取りは約 0.3 ms（200回で 58〜59 ms を5回、手元の WSL2）。
- 読み取りのたびに、近くのクライアントへ破壊の粒子とアイテムの出現のパケットが届く。複製先を 160〜360 ブロック上にしても届いた（手元）。どう見えるかは測っていない。
- 出し入れをイベントだけで追うことはできない。`playerInteractWithBlock` は入らなかった操作でも before・after の両方が届き、区別は前後の個数でしかつかない。ホッパーによる出し入れでは、このイベントは届かない（BDS）。

BE で書く：

- `replaceitem block`、`loot replace block`、`loot insert` はどれも失敗し、中身は変わらない（BDS）。
- 上に置いたホッパーに入れたアイテムは、名前と説明ごと壺に入る。ただし 20 tick 待って確かめたもので、同じ tick には終わらない（BDS）。
- `item` を書いた構造物の読み込みと、中身の入った壺の `clone` は、その tick で中身ごと置ける（BDS）。
- 中身のある壺への同じ `setblock decorated_pot` は 0 を返し、中身も残る。空にするには一度 `air` にする（BDS）。

## 容器の `lock`

Java の規則（たるに `{items:"minecraft:barrier"}`）：

| 操作 | 結果 | 根拠 |
| --- | --- | --- |
| 鍵なしの容器 | `lock` キーがなく、`unless data block … lock` が成立する | Java |
| 同じ値をもう一度 `set`、ないのに `remove` | 失敗する | Java |
| 素手、違うアイテム | 開かない | Java |
| 一致するアイテムを利き手に持つ | 開く | Java |
| 一致するアイテムをオフハンドに持つ | 開かない | Java |
| クリエイティブで素手 | 開かない | Java |
| しゃがんでブロックを持って右クリック | 隣にブロックを置く | Java |
| `item replace block`、下のホッパー、破壊 | 鍵に関係なく中身を動かせる | Java |

BE：

- 構造物の NBT に `Lock`（文字列）や `lock`（複合）を書いても、たるは開いた（BDS）。
- `beforeEvents.playerInteractWithBlock` をキャンセルすると、容器の画面は開かない。持ち物が一致するときはそのまま開く（BDS、クライアント）。
- **素手の右クリックでも before イベントは届く。** `itemStack` は `undefined` になる。GameTest の `interactWithBlock` では届かず、容器も開いてしまうため、素手の判定は擬似プレイヤーでは試せない（クライアント、BDS）。
- `player.isSneaking` は before イベントの中で読める。しゃがんでアイテムを持つ操作だけキャンセルしなければ、Java と同じく隣に石を置けた。しゃがんだ素手はキャンセルできた（クライアント）。
- 鍵を付けた容器からも、ホッパーは中身を取り出す。キャンセルの影響を受けない（BDS）。
- `blockContainerOpened` は、チェストでは素手で開いたときも届く。たるでは開いても届かなかった（BDS）。

## `LootTable`

散らし方、あふれ、条件の `this` と位置、変換後の再現は [#1032 の記録](1032-container-loot-table.md)にある。

Java の規則：

| 操作 | 結果 | 根拠 |
| --- | --- | --- |
| 中身のある容器に `LootTable` を `set` | 元の中身が消える。`Items` キーもなくなる | Java |
| `data get`、`data modify … Items`、`data remove … Items` | 展開されず、書いた `Items` も捨てられる | Java |
| 開く、`if items block`、`item replace`、`loot insert`、ホッパー、破壊 | その時に展開され、`LootTable` キーが消える | Java（`item replace` などは結果の NBT、ホッパーはキーの有無） |
| `data remove … LootTable` | 空の容器になる | Java |
| 存在しない表の名前 | `set` は成功し、キーが残る | Java |
| 鍵が付いていて開けなかった | 展開されない | Java |
| 飾り壺 | `set` で `item` が消える。アイテムを入れようとした時か壊した時に展開される | Java |

BE：

- 構造物の NBT に書いた `LootTable`（`loot_tables/….json`）は、チェストを開く・ホッパーで抜く・壊すときに展開される。ビヘイビアーパックの独自の表でも動いた（BDS）。
- 飾り壺の `LootTable` も、壊す・ホッパーで抜く・アイテムを入れるときに展開される（BDS）。
- 展開前のチェストは、スクリプトからは空に見える。スクリプトで読んだり書いたりしても展開されず、後で開くと書いたアイテムに加えて展開された（BDS）。
- 存在しない表を指すチェストも空に見え、読み込みは成功する（BDS）。
- `loot insert … loot "表"` は、その場でチェストに中身を入れる。飾り壺には入らない。`LootTableManager.generateLootFromTable` も同じ中身を返す（BDS）。

## 測っていないこと

- つながった大きいチェストの片側だけに `LootTable` がある場合（鍵は [#1031](1031-container-lock.md) で測った）
- 1.21.1 以前の `Lock`（名前の文字列）の一致の規則
- 実機の画面での見え方（キャンセル時の腕の動き、複製した壺の粒子と音）

## クライアントの測り方

リポジトリ直下でサーバーとパックを準備してから実行する。`JE2BE_BLOCK_NBT_RESULTS` に出力先のディレクトリを渡すと、`results.client.json` を書き出す。

```sh
probe_dir=$(mktemp -d)
npm install --prefix "$probe_dir" --ignore-scripts bedrock-protocol@3.62.0
NODE_PATH="$probe_dir/node_modules" node poc/block-nbt-keys/client.ts
```
