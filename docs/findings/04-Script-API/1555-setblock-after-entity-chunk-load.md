# エンティティを送った未読み込みのチャンクは、読めた後も 1〜3 tick `setblock` が効かない（#1555）

2026-12-26、開発機、BDS 1.26.71.1。`tickingarea add` で 1 チャンクを読ませ、毎 tick、`Dimension.isChunkLoaded`・`getBlock` と、まだ触っていない位置への `execute in <次元> run setblock … gold_block` の `successCount` を記録した。チャンクは試行ごとに別の、まだ生成していないもの。

| 領域を足す前 | 次元 | 試行 | `isChunkLoaded` と `getBlock` が読めた tick の `setblock` | 効くまでの遅れ |
| --- | --- | --- | --- | --- |
| 何もしない | ネザー | 29 | 29 回とも成功 | 0 tick |
| 何もしない | オーバーワールド・エンド | 各 18 | すべて成功 | 0 tick |
| 豚を `tp` でそのチャンクへ送る | ネザー | 20 | 20 回とも `successCount` 0 | 1 tick が 8 回、2 tick が 7 回、3 tick が 5 回 |

- 豚を送ってから領域を足すまでの間（0・1・3・10・20 tick、各 4 回）によらず起きた。
- 失敗した `setblock` は例外を投げず、`getBlock` は地形のブロックを返す。**`isChunkLoaded` と `getBlock` だけを待っても、`setblock` が効くことにはならない。`successCount` を見る。**
- `isChunkLoaded` と `getBlock` は、どの試行でも同じ tick に読めるようになった。
- 成功した `setblock` のブロックは、読めてから約 60 tick の間に地形の生成で上書きされなかった（全試行）。
- 豚を送る条件は、ネザーのほかの次元とほかのエンティティでは測っていない。
- エンティティを送らない場合は、[#1514](1514-ticking-area-load.md) の `fill` と同じく、読めた tick から効く。

## `entity-by-id.servers.test.ts` の揺れ

ネザーのテストの前に、同じサーバーの別のテストが豚を `execute in nether run tp @s 0 100 0` で未読み込みのチャンクへ送っていた。`setblock` の結果を記録する形にして新しいワールドで 6 回流すと、4 回は `successCount` 1、2 回は 0 だった。0 の 2 回は、その後の 12 回の読み取り（約 25 tick）もずっと `netherrack` で、後から上書きされたのではない。

`setblock` の `successCount` が 1 になるまでやり直す形に直した後は、新しいワールドで 9 回続けて通った。

## 測り方

パックのスクリプトの要点（`d` は対象の `Dimension`、`ow` はオーバーワールド、`x0`・`z0` はチャンクの角）。

```js
const pig = ow.spawnEntity("minecraft:pig", {x: 4.5, y: 100, z: 5.5}); // 「何もしない」では省く
pig.runCommand(`execute in nether run tp @s ${x0} 100 ${z0}`);
await system.waitTicks(wait); // 0 のときは待たない
ow.runCommand(`execute in nether run tickingarea add ${x0} 100 ${z0} ${x0 + 15} 100 ${z0 + 15} ${name}`);
for (let k = 0; ; k++) { // 読めてから 60 tick まで
  const p = {x: x0 + k % 16, y: 100 + (k >> 4), z: z0 + 8};
  const loaded = d.isChunkLoaded(p), before = d.getBlock(p)?.typeId; // 読めない間の例外は「なし」と区別して記録
  const ok = ow.runCommand(`execute in nether run setblock ${p.x} ${p.y} ${p.z} gold_block`).successCount;
  // loaded・before・ok と、これまでに置けたブロックが残っているかを記録する
  await system.waitTicks(1);
}
```
