# 読み込み範囲の外への tryTeleport（#521）

BDS 1.26.66.1、`@minecraft/server` 固定版で測定した。ブリッジの既定どおり、ticking area は x・z とも 0〜63（チャンク 0〜3）。

## 実測

検証パックに一時的な要求を足し、ticking area の読み込みを待った後、同じ要求の中で次を行った（3回の起動で同じ結果）。

1. `spawnEntity("minecraft:armor_stand", {x: 1.25, y: 90, z: 2.75})`
2. `tryTeleport({x: 2.5, y: 95, z: 4.25}, {keepVelocity: true})`（範囲内）
3. 範囲外へ `tryTeleport` または `teleport`（`keepVelocity: true`）

| 行き先 z | `isChunkLoaded` | `tryTeleport` | 直後と 300 ms 後の z | `teleport` | 300 ms 後の `getEntities` |
| --- | --- | --- | --- | --- | --- |
| -2.5（範囲に隣接するチャンク z=-1） | false | true | -2.5 | 成功 | z=-2.5 で残る |
| -40.5 | false | false | 4.25 のまま | 成功 | 見つからない |
| -5000.5 | false | false | 4.25 のまま | 成功 | 見つからない |
| 9000.5 | false | false | 4.25 のまま | 成功 | 見つからない |

- `tryTeleport` は読み込まれていないチャンクへの移動を拒んで false を返し、位置は変わらない。`index.d.ts` の「destination chunk is unloaded の場合に失敗しうる」という記述と一致した。
- 範囲に隣接するチャンク z=-1 は、`isChunkLoaded` が false でも移動できた。変更前のシナリオ `datapack/entity-nbt-write` は手元の単独実行 9 回（うち CPU 負荷をかけた 4 回）ですべて通り、位置を記録した 5 回では起動後 tick 3〜5 の z=-2.5 への移動が成功した。
- `teleport` は例外なく位置を変えたが、エンティティは列挙から外れた（未読み込みのチャンクと共に退避されたとみられるが、未確認）。

## canary の失敗との対応

`datapack/entity-nbt-write` は ticking area の中（z=4.25）にいる防具立てを `data modify entity … Pos[-1]` で z=-2.5 へ移していた。ランタイムは `Entity.tryTeleport` を使い（`packages/runtime-host/src/entity-nbt.ts` の `applyTransform`）、false のときはその命令を失敗させる。canary と CI の再試行前に観測した `bedrock=[0,95,4.25]` は、上の表で `tryTeleport` が false になった場合の位置（z=4.25 のまま、後続の `Pos[0]` 書き込みで x=0）と一致する。手元では隣接チャンクへの移動の失敗は再現しなかったため、CI で隣接チャンクが拒まれる条件は推定にとどまる（隣接チャンクの読み込みが間に合わない時点で動作した場合）。

シナリオの移動先を z=12.5 に変え、x・z とも 0〜63 の範囲に収めた（`docs/scenarios.md`）。Java の正解は記録し直した。

## 再現

検証パック（`packages/bridge-pack/src/main.ts`）の `handlers` に一時的に次を足し、`BedrockServer.start({})` の後で `bds.request("tmpTp", {tag, plain, pos: [2.5, 95, z]})` と `bds.request("entities", {query: {tags: [tag]}})` を呼ぶ。

```ts
tmpTp: (req) => {
  const e = dim(req).spawnEntity("minecraft:armor_stand", {x: 1.25, y: 90, z: 2.75});
  e.addTag(String(req.tag));
  const a = e.tryTeleport({x: 2.5, y: 95, z: 4.25}, { keepVelocity: true });
  let b: unknown;
  if (req.plain) { try { e.teleport(vec(req.pos), { keepVelocity: true }); b = "teleported"; } catch (err) { b = String(err); } }
  else b = e.tryTeleport(vec(req.pos), { keepVelocity: true });
  return { a, b, pos: [e.location.x, e.location.y, e.location.z], tick: system.currentTick, loaded: dim(req).isChunkLoaded(vec(req.pos)) };
},
```
