# 容器の `lock` の値・消える条件・再現（#1031）

Java 26.3（Fabric Carpet）と BDS 1.26.70.3、`@minecraft/server` 2.11.0 で 2026-12-19 に測った。基本の規則（素手・オフハンド・しゃがみ）は [#1006 の記録](1006-pot-lock-loot-table.md#容器の-lock)にある。

根拠の欄の意味は次のとおり。

- **Java**：[java.servers.test.ts](../../../poc/container-lock/java.servers.test.ts) と[結果](../../../poc/container-lock/results.java.json)
- **シナリオ**：[container-lock.json](../../../scenarios/datapack/container-lock.json)。Java の記録と変換後の BDS を比べる
- **変換**：[container-lock.servers.test.ts](../../../packages/runtime-host/src/container-lock.servers.test.ts)。Java で保存したワールドを変換し、BDS の擬似プレイヤーで右クリックする

## 値

| 操作 | Java の結果 | 根拠 |
| --- | --- | --- |
| `items:stone`・`items:[stone]` を書く | `items:"minecraft:stone"` として保存される。値が変わるので、同じ命令をもう一度実行しても成功する | Java、シナリオ |
| 保存される形のまま書く（`items:"minecraft:barrier"`） | 2回目は失敗する | Java、シナリオ |
| `count:{min:2,max:2}`、`custom_name:{text:"x"}`、`predicates` の `custom_data:{a:1}` | `2`、`"x"`、文字列 `"{a:1}"` になる | Java、シナリオ |
| 知らないキー、空の `count`・`components`・`predicates`、存在しないアイテム ID | そのキーだけ捨てる。何も残らなければ `{}` | Java（知らないキーと、空の `count`・`components` はシナリオも） |
| `{}` | `lock` キーは残り、素手でもどのアイテムでも開く | Java |
| `items:[]` | どのアイテムでも素手でも開かない | Java |
| `""`・文字列・数 | 命令は成功し、鍵がなくなる | Java（`""` はシナリオも） |
| `Lock` を書く | 命令は成功するが、`lock` は変わらない | Java |
| `lock{items:"barrier"}` の条件 | 成立しない。名前空間を補わない | Java、シナリオ |

`lock` を持つのは、チェスト、トラップチェスト、銅のチェスト、樽、ホッパー、ディスペンサー、ドロッパー、かまど、溶鉱炉、燻製器、醸造台、シュルカーボックス、クラフター、ビーコン。エンダーチェスト、ジュークボックス、書見台、飾り壺、彫刻された本棚では、命令は成功しても値が残らない（Java）。

鍵の `custom_name` は書式まで比べる。`"x"` の鍵は、赤い `x` や `item_name` が `x` のアイテムでは開かない（Java）。

## 鍵が消える条件

| 操作 | 鍵 | 根拠 |
| --- | --- | --- |
| 同じ種類のブロックへの `setblock`・`fill`（向きが変わる場合も） | 残る | Java、シナリオ |
| `setblock … destroy` | 消える | Java、シナリオ |
| `fill … destroy` | 消える | Java |
| NBT 付きの `setblock`（`{}`・`{Items:[]}`） | NBT に `lock` がなければ消える | Java（`{Items:[]}` はシナリオも） |
| 別の種類のブロックへの `setblock` | 消える | Java、シナリオ |
| `clone` | 元のブロックの鍵が写る。元に鍵がなければ消える | Java、シナリオ |

## つながった大きいチェスト

どちらの半分に鍵があっても、どちらを右クリックしても、両方の鍵に合うアイテムでだけ開く（Java）。変換後のワールドでも、左半分だけに鍵があるチェストで同じ結果になった（変換）。

## BE での再現

- パックが位置ごとに値を持ち、合わない右クリックを `beforeEvents.playerInteractWithBlock` でキャンセルする。変更は動的プロパティに保存し、再起動後も残る（変換）。
- 関数で付け外しした鍵、保存済みの鍵、名前・個数の条件で、開く・開かないが Java と一致した（変換）。
- GameTest では素手のイベントが届かない。素手は[単体テスト](../../../packages/runtime-host/src/container-locks.test.ts)で `itemStack` が `undefined` のイベントを使って確かめた。
- しゃがんでアイテムを持つ右クリックはキャンセルしない（変換）。擬似プレイヤーはその後ブロックを置かなかったが、実クライアントでは置けた（#1006）。
- ランタイムを通らずにブロックが `air` になった場合も、巡回で検出して鍵を消す（変換）。

## 実際のマップ

`この家には玄関がない` の保存済みの鍵 42 個は、すべて変換後の表に入った（手元。条件は `items:"minecraft:barrier"`）。仕掛けで使う 3 つのチェストは、どれも大きいチェストではない。

## 測っていないこと

- 1.21.1 以前の `Lock`（名前の文字列）の一致の規則
- `place template` で置いた構造物に入っている鍵
- 開けなかったときの Java の表示と音
