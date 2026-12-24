# `light` のアイテムと BE の `light_block`（#1357）

Java 26.3 と BDS 1.26.70.3 で測った。根拠は、BE の ID ごとの結果が [`poc/give-light`](../../../poc/give-light)（`results.json`）、Java との照合がシナリオ [`convert/give-light`](../../../scenarios/convert/give-light.json)。

Java の `give`・`item replace` で `block_state` なしの `light` を渡して置くと、明るさ 15 のブロックになる。

BE では、データ値のない `minecraft:light_block` は明るさ 0 のアイテムを指す。

| 作り方 | 持ち物の ID | 空の光が届かない場所に置いたときの明るさ |
| --- | --- | --- |
| `give … light_block 2 0`、`give … light_block_0 2 0`、`new ItemStack("minecraft:light_block")` | `minecraft:light_block_0` | 0 |
| `give … light_block 2 15`、`give … light_block_15 2 0`、`new ItemStack("minecraft:light_block_15")` | `minecraft:light_block_15` | 15 |

- `clear` と `hasitem` の `light_block` は `light_block_0` にだけ一致し、`light_block_15` には一致しない。`light_block_15` はその逆。`clear` のデータ値を -1 にしても 0 にしても同じ
- `ItemStack.typeId` は `light_block` を返さない。ID を文字列で比べるランタイムの `if items` と条件付きの `clear` は、対応先が `light_block` のままでは `light` に一致しない

固定した Geyser の対応表は `minecraft:light` を `minecraft:light_block` に対応させている。`npm run setup:mappings` が対応先を `minecraft:light_block_15` に補正する（`packages/converter/src/geyser.ts`）。補正後は、`give`・`item replace` の後の `clear`・`if items`、置いたブロックの明るさ、変換前から樽に入っていた `light` の `if items` が Java と一致した。
