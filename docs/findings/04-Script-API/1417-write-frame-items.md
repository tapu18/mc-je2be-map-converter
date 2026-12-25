# 額縁の中身の書き換え（#1417）

Java 26.3、BDS 1.26.71.1、`@minecraft/server` 2.11.0（安定版の範囲）で 2026-12-25 に測った。

- **向き**：[turn.servers.test.ts](../../../poc/item-frame/turn.servers.test.ts) と[結果](../../../poc/item-frame/results.turn.json)。BDS だけ
- **書き換え**：シナリオ [`datapack/frame-item-write`](../../../scenarios/datapack/frame-item-write.json)。Java の記録と BE の結果を比べる。再起動の後の中身も含む
- **保存済みの額縁の書き換え**：シナリオ [`datapack/saved-frame-item-write`](../../../scenarios/datapack/saved-frame-item-write.json)。額縁を召喚する行のないパックで、[#1416](1416-saved-frames.md) のエンティティが付いた額縁に書く

## 置いた額縁の向きを変える（向き）

上向き（`facing_direction` 1）でアイテム入りの額縁 1 個だけの構造物を置き、同じ処理の中で `setPermutation` で向きを変えた。6 種類のアイテム（ブロックと頭を含む）、額縁と光る額縁、6 方向の 72 通り。

- 支えが変えた後の向きの側にしかなくても、全部で向きと中のアイテムの種類が保たれ、40 tick 後も同じだった。何も落ちなかった。
- 中身のある額縁の上に別のアイテムの構造物を置くと、先に空にしなくてもアイテムが入れ替わる。何も落ちなかった。

したがって、構造物は向きごとに作らなくてよい。

## Java の額縁への書き込み（書き換え）

| 操作 | 結果 |
| --- | --- |
| `count` に 2 以上を書く | 成功し、読むと 1 のまま。同じ `count:6` のスタックを 2 回続けて書くと、2 回とも成功する |
| 同じ中身をもう一度書く | 失敗する（個数が 1 のとき） |
| `Item.id` に `minecraft:air` | 空になる。空の額縁にもう一度書いても成功する |
| `Item` に `{}`、または `id` が `minecraft:air` のスタック | 空になる |
| 空の額縁の `Item.count` に書く | 成功するが、空のまま |
| `Item.id` だけを変える | コンポーネントは残る |
| `loot replace entity … container.0`・`contents` | 入る（結果は 1）。対象が 2 個なら結果は 2 |
| `loot replace entity … container.1`、個数 0 の指定 | 結果は 0 で、中身は変わらない |
| 何も出ないルートテーブル | 結果は 0 で、中身は変わらない。個数 2 を指定すると結果は 1 になり、空になる |
| `item replace entity … container.0`・`contents` | どちらも書ける。`container.1` は失敗する |

## BE での再現

- 変換器が、アイテム・額縁の種類・`ItemRotation` ごとに 1 ブロックの構造物をパックに入れる。書き換えるときは、それを置いてから向きを合わせる。
- コマンドに直接書いた値は同じ NBT の構造物を使う。それがなければ、種類だけの構造物を使う。スタック全体はエンティティの枠に残し、後の読み取りに使う。
- 種類が変わらない書き換えは、エンティティの枠だけを変える。ブロックには触れない。
- 使える構造物がなければ、何も変えずに命令を失敗させる。

シナリオ `datapack/frame-item-write` の Java の記録と BE の結果は一致した。

## 保存済みの額縁

変換器は、エンティティを付ける保存済みの額縁の種類と `ItemRotation` についても構造物を作る。シナリオ `datapack/saved-frame-item-write` で、中身のある額縁・空の額縁・`Item.id` を空気にした額縁・横向きの額縁・レバーと同じブロックの額縁の書き換えと、再起動の後の中身が、Java の記録と一致した。

BE で画面に出る `ItemRotation` は Script API で読めないため、このシナリオでは比べていない。構造物に保存した回転が入ることは `packages/converter/src/datapacks.test.ts` で確かめている。
