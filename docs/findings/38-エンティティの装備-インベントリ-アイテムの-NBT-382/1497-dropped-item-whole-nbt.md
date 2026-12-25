# 落下アイテムの NBT 全体の写し（#1497）

Java 26.3、BDS 1.26.71.1 で 2026-12-25 に測った。

- **シナリオ**：[`datapack/item-whole-nbt`](../../../scenarios/datapack/item-whole-nbt.json) と [Java の記録](../../../scenarios/datapack/item-whole-nbt.java.json)。BE の結果は 3 回とも一致した

## Java の動き

| 操作 | 結果 |
| --- | --- |
| パスなしの `data get entity` | 1 を返す |
| 全体を storage へ写し、`UUID` を写す先の値に替えて、別の落下アイテムの `{}` へ `merge` | 1 を返す。`Item`・`Tags`・`PickupDelay`・位置が元の個体と同じになる。`Tags` は置き換わり、写す先のタグは残らない |
| 自分の全体を同じ tick に自分へ `merge` | 何も変わらず失敗する |
| `UUID` だけが違う複合を `merge` | 成功するが、個体の `UUID` は変わらない |
| 全体を写した `Item` のエンチャントの一部を変えて `merge` | 変えたレベルだけが変わる |

## BE での再現

- ランタイムが読めるキーをまとめて返す。読めないキーは入れず、行は失敗させない。
- `Item` には、storage を通しても残るように、名前・説明・エンチャント・`unbreakable` を加える。`Item` のパスで読む値は変えていない（[#1353](1353-dropped-item-stack.md)）。
- `merge` は、断られ得る中身を先に書き、新しい個体にほかのキーを書く。

返すキーと省くキーは[対応表](../../compatibility/entities.md#落下アイテムの-nbt-全体)にある。
