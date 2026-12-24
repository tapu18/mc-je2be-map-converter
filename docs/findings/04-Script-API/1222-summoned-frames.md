# 召喚した額縁の選択と中身の判定（#1222）

Java 26.3、BDS 1.26.70.3、`@minecraft/server` 2.11.0（安定版の範囲）で 2026-12-24 に測った。

根拠の欄の意味は次のとおり。

- **測定**：[insert.servers.test.ts](../../../poc/item-frame/insert.servers.test.ts) と[結果](../../../poc/item-frame/results.insert.json)。BDS だけ
- **謎解き**：シナリオ [`convert/item-frame-puzzle`](../../../scenarios/convert/item-frame-puzzle.json)。試験プレイヤーが額縁にアイテムを入れ、関数が中身を調べて空にする
- **召喚**：シナリオ [`datapack/summon-frames`](../../../scenarios/datapack/summon-frames.json)。位置・向き・`kill`・`tp`・再起動・支えの消失

シナリオは Java の記録と BE の結果を比べる。

## Script API で読めるもの

| 項目 | 結果 | 根拠 |
| --- | --- | --- |
| `Block.getItemStack(1, true)` | 中のアイテムの種類だけが正しい。名前・説明文・耐久値・動的プロパティは失われ、説明文は `(+DATA)` になる | 測定 |
| 空の額縁の `getItemStack` | 額縁自身（`minecraft:frame`・`minecraft:glow_frame`）を返す | 測定 |
| `minecraft:item_frame` 部品 | 安定版では `undefined` | 測定 |
| 額縁を右クリックしたときの `playerInteractWithBlock` | 前のイベントの `itemStack` と後のイベントの `beforeItemStack` に、名前・説明文・耐久値・動的プロパティがそろったスタックが入る。重ねられないアイテム、光る額縁、アドベンチャーモードでも同じ | 測定 |
| 前のイベントで受け取ったスタック | `clone()` はできるが、写しの個数（`amount`）は書き換えられない。イベントの後で直す | 謎解き |
| 中身のある額縁に別のアイテムを使う | 回るだけで、中身も手持ちも変わらない | 測定 |

## Script API でできる操作

| 操作 | 結果 | 根拠 |
| --- | --- | --- |
| 同じ額縁の `setPermutation` | 中のアイテムは残る | 測定 |
| `setType("air")` の後に額縁を `setPermutation` | 空の額縁になる。何も落ちない | 測定 |
| `createFromWorld` と `place` | 中のアイテムごと写せる | 測定 |
| 中身のある額縁をプレイヤーが殴る | 最初の一撃で、入れたときのスタックがそのまま落ちる（動的プロパティも残る） | 測定 |
| 支えのない額縁 | 空気になり、額縁のアイテムが落ちる。後から支えを消しても同じ | 測定 |

## Java の額縁

- 指定した座標を含むブロックに付く。中心は、支えの面から 1/32 離れた位置（ブロックの中心から 0.46875 支え側）になる。`Facing` を省くと 0（下向き）。`tp` の後も移動先のブロックの同じ位置に合わせる（召喚）。
- 向きは、上向きの額縁の `Rotation` が `[0f,-90f]`、下向きが `[0f,90f]`（召喚）。
- プレイヤーが 5 個持っていても入るのは 1 個（謎解き）。
- `data remove entity … Item` は中身を落とさずに消す。空の額縁への 2 回目は失敗する（召喚）。
- `kill` は額縁も中身も落とさない（謎解き・召喚）。
- 支えのない場所への召喚は成功し、2 tick 後にはまだアイテムにならない。120 tick 以内に額縁のアイテムになって落ちる（召喚）。
- レバーのあるブロックにも召喚できる（召喚）。

## BE での再現

BE の額縁ブロックと、同じブロックに置く専用エンティティ（`je2be:item_frame`・`je2be:glow_item_frame`）を組にする。

- セレクタ・タグ・スコアはエンティティが受け持つ。
- 中身があるかどうかと種類は、額縁ブロックから読む。プレイヤーの出し入れはブロックに起きるため。
- 名前や `custom_data` を含むスタックは、エンティティの 1 枠の持ち物に写しを残す。召喚時の `Item` と、右クリックのイベントのスタックが元になる。種類がブロックの中身と同じときだけ使う。
- スクリプトは額縁にアイテムを入れられない。`Item` 付きの `summon` のために、変換器がアイテム・回転ごとに 1 ブロックの構造物をパックに入れる（向きは置いた後に合わせる。[#1417](1417-write-frame-items.md)）。
- `data remove … Item` は、ブロックを空気にしてから空の額縁を置き直す。
- 支えのない場所と、ほかのブロックがある場所では、ブロックを置かずエンティティだけを出す（見えない）。支えがなければ約 100 tick 後にアイテムとして落とす。

両シナリオで、Java の記録と BE の結果が一致した。`type`・`tag`・`nbt={Item:{…}}` での選択、`if items entity … contents`、`if data entity @s Item`、`data get entity … Item.…`、`data remove entity … Item` を含む。

## 差

- `Fixed`・`Invulnerable`・`Invisible`・`ItemDropChance` は再現せず、変換レポートに出す（`CMD_SUMMON_NBT`・`DP_SUMMON_NBT`）。プレイヤーは固定の額縁も壊せる。
- プレイヤーが置いた額縁はブロックだけで、セレクタで選べない（保存済みの額縁は [#1416](1416-saved-frames.md) で選べるようにした）。`tag=` のない `type=item_frame` の行に `CHAIN_FRAME_SELECTOR`・`DP_FRAME_SELECTOR` を出す。
- `data modify entity … Item`・`item replace entity … contents`・`loot replace entity` での書き込みは、[#1417](1417-write-frame-items.md) で対応した。
- 召喚したときの `Item` は、プレイヤーが取り出すと、エンチャント・本の中身と、1 個しか重ねられないアイテムの `custom_data` などが残らない。ランタイムの判定には使える。プレイヤーが入れたアイテムは元のまま出てくる。

## 測っていないこと

- 実クライアントでの見た目
- ピストンや爆発で額縁が外れたとき
- 地図を入れた額縁
