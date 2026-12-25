# `getBlocks` の条件が一致するブロック（#1477）

対象: BDS 1.26.71.1、`@minecraft/server` 2.11.0。
根拠: [poc/get-blocks-filter](../../../poc/get-blocks-filter/record.ts) と[結果](../../../poc/get-blocks-filter/results.bedrock.json)。CI では流さない。`fill` の変更数は、シナリオ `datapack/fill-count-mixed` で Java の記録と比べた。

`Dimension.getBlocks` の条件は、`fill … replace` の条件と同じブロックを選ばない。違いは 3 つある。

## 旧 ID を引き継ぐ種類は、別の種類にも一致する

全 1,506 種類（空気を除く）を既定の状態で 1 個ずつ置き、`includeTypes` に 1 種類ずつ渡した。次の 12 種類（40 組）は、右の種類も返した。逆向き（`red_sand` で `sand`）には一致しない。

| 渡した種類 | ほかに一致した種類 |
| --- | --- |
| `stone` | `granite`、`polished_granite`、`diorite`、`polished_diorite`、`andesite`、`polished_andesite` |
| `sand` | `red_sand` |
| `dirt` | `coarse_dirt` |
| `sandstone` | `chiseled_sandstone`、`cut_sandstone`、`smooth_sandstone` |
| `red_sandstone` | `chiseled_red_sandstone`、`cut_red_sandstone`、`smooth_red_sandstone` |
| `quartz_block` | `chiseled_quartz_block`、`quartz_pillar`、`smooth_quartz` |
| `purpur_block` | `purpur_pillar`、`deprecated_purpur_block_1`、`deprecated_purpur_block_2` |
| `prismarine` | `dark_prismarine`、`prismarine_bricks` |
| `cobblestone_wall` | `andesite_wall`、`brick_wall`、`diorite_wall`、`end_stone_brick_wall`、`granite_wall`、`mossy_cobblestone_wall`、`mossy_stone_brick_wall`、`nether_brick_wall`、`prismarine_wall`、`red_nether_brick_wall`、`red_sandstone_wall`、`sandstone_wall`、`stone_brick_wall` |
| `anvil` | `chipped_anvil`、`damaged_anvil`、`deprecated_anvil` |
| `sponge` | `wet_sponge` |
| `tnt` | `underwater_tnt` |

40 組すべてで、次のことも確かめた。

- `Block.matches`・`BlockPermutation.matches` と、BE の `execute if block` も同じ組に一致する
- `excludeTypes` も右の種類を除く
- `includePermutations`・`excludePermutations` は区別する
- `fill … replace <左の種類>` は右の種類を置き換えない
- `{includeTypes: [左], excludeTypes: [右]}` は左だけを返す

全種類の `BlockPermutation.resolve(id)` に `matches` を使えば、ワールドに置かずに同じ組が得られる。ただし 1 種類について全種類に問い合わせるので、600 種類分では 3.6 秒かかった（1 回、ほかのテストと並行）。ランタイムは上の 12 種類だけ問い合わせる。BDS を上げたら PoC を流し直し、表と `shared-ids.ts` の一覧を比べる（`shared-ids.data.test.ts`）。

`bubble_column`、`fire`、`soul_fire`、`flowing_water`、`flowing_lava` は、置いた形が残らず調べられなかった。

## 層のどれか 1 つが条件をすべて満たせば一致する

BE のブロックは 2 層あり、水入りブロックの水は 2 層目に入る。`stone`、`glass`、`oak_fence`、空気を 1 個ずつ並べ、同じ 16×16×16 の区画の離れた場所に水入りのフェンスを置く前後で比べた。

| 条件 | 置く前 | 置いた後 |
| --- | --- | --- |
| `includeTypes: [air]` | 空気だけ | 4 個すべて |
| `excludeTypes: [stone]`、`excludePermutations: [stone]` | `stone` 以外の 3 個 | 4 個すべて |
| `excludeTypes: [air]` | 空気以外の 3 個 | 同じ |
| `includeTypes: [stone, glass]` と `excludePermutations: [stone]` | `glass` だけ | 同じ |

置いた後の結果は、2 層目の空気が条件を満たすと考えると説明できる。水入りブロックを消しても、次の tick でも元に戻らなかった。`includeTypes: [water]` は水入りのフェンスも返す。

## 一度もブロックが置かれていない区画は、空気も返さない

地面から離れた 1,372 個の空気の範囲で、条件なしの `getBlocks` は 0 個だった。石を 1 個置くと 1,372 個になり、石を消してもそのままだった。

## `fill` の変更数の数え方

ランタイムの `countFill` は、空気以外の層を持つ場所の数（`excludeTypes: [air]`）を基準にし、空気の数は体積との差で求める。水は「空気以外の層を持つ場所」から「空気でも水でもない層を持つ場所」を引く。旧 ID を引き継ぐ種類は、条件にない種類を `excludeTypes` で除く。

シナリオ `datapack/fill-count-mixed` の 29 個の `fill` のうち、直す前は 14 個の変更数が Java より多かった。

| 範囲 | Java | 直す前 |
| --- | ---: | ---: |
| `stone` 2 個と花崗岩・閃緑岩・安山岩の `replace stone` | 2 | 5 |
| `sand` 2 個と `red_sand` 2 個の `replace sand` | 2 | 4 |
| 水入りブロックがある区画で、空気 2 個を含む 5 個の `keep` | 2 | 5 |
| 同じ区画で、`gold_block` 2 個を含む 5 個の `fill … gold_block` | 3 | 5 |
| 水 2 個と水入りハーフブロック 1 個の `replace water` | 2 | 3 |

何もない区画の `fill` は、このシナリオでは直す前も一致した。区画が空のままかどうかを、シナリオでは確かめていない。

`execute if block` の同じずれは [#1500](../35-execute-if-unless-の条件-377/09-旧-ID-を引き継ぐ種類の条件-1500.md) で直した。
