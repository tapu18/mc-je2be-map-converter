# 判定基準 `minecraft.mined:<ブロック>`（#1425）

Java 26.3、BDS 1.26.71.1。

## Java が数える道具

根拠は [`poc/mined-blocks/java.servers.test.ts`](../../../poc/mined-blocks/java.servers.test.ts)。Java の全 1,286 ブロックを、素手と 36 種の道具（ツルハシ・斧・シャベル・クワ・剣・ハサミ）でサバイバルのプレイヤーに壊させた。壊す速さは属性と採掘速度上昇で上げ、道具は壊れないようにした。結果は `packages/core/src/runtime/mined-tools.ts` にある。

| 数える道具 | ブロックの数 |
| --- | ---: |
| 素手を含むすべて | 799 |
| ツルハシすべて | 355 |
| 石・銅・鉄・ダイヤモンド・ネザライトのツルハシ | 90 |
| 鉄・ダイヤモンド・ネザライトのツルハシ | 12 |
| ダイヤモンド・ネザライトのツルハシ | 5 |
| シャベルすべて（`snow`・`snow_block`） | 2 |
| 剣すべてとハサミ（`cobweb`） | 1 |
| 数えない | 22 |

- 道具が合わないと、ブロックは壊れるが数えない。凝灰岩レンガは素手やシャベルでは数えない。
- 数えない 22 種のうち 21 種は、サバイバルでは壊れなかった（岩盤、水、コマンドブロックなど）。残る `dragon_egg` はその場から消えるが、数えない。

## Java と BDS の比較

根拠は [`mined-criteria.servers.test.ts`](../../../packages/runtime-host/src/mined-criteria.servers.test.ts)。Java で保存したワールドを変換し、同じ 22 手順の後の値を手順ごとに比べた。Java は素の接続のプレイヤー、BDS は GameTest の擬似プレイヤーで壊した。

| 操作 | 両方の結果 |
| --- | --- |
| 合う道具で壊す（BE で ID が違う `bricks`・`snow`・`snow_block`、二段の `oak_slab`、点灯した `redstone_lamp` を含む） | 1 増える |
| 素手・シャベルで凝灰岩レンガを壊す、木のツルハシで鉄鉱石を壊す | 変わらない |
| クリエイティブで壊す | 変わらない |
| `setblock … air destroy`、`fill … air destroy` | 変わらない |
| 別のブロック（`tuff`、`stone_bricks`）を壊す | 変わらない |
| 1 つの BE の ID を分け合う `torch` と `wall_torch`、`cauldron` と `water_cauldron` を壊す | それぞれの基準だけが 1 増える |
| 変換前に保存した値 5 がある | 5 から増える |

## tick の中の順

- Java では、プレイヤーが壊した後、最初に加算後の値を読むのは次の tick の `#minecraft:tick` の関数だった。常時実行のリピートのコマンドブロックと `schedule` の関数は、その後に読んだ。
- BDS で `playerBreakBlock` を受けた時点で加算すると、コマンドブロックから呼んだ関数が tick 関数より先に加算後の値を読んだ。
- 加算を、コマンドブロックのチェーンの後、tick 関数の前まで遅らせると、Java と同じ順になった。
