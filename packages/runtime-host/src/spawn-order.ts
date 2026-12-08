// Java の sort 指定なしの @e は、ワールドに加わった順（召喚順・読み込み順）に並ぶ。BE の Dimension.getEntities() は
// 位置順に見える並びを返す（#736）。BE のエンティティ ID は保存と再起動をまたいで保たれ、上位 32 ビットが起動ごとに
// 1 ずつ減る値（-2, -3, ...）、下位 32 ビットが起動内の通し番号になる（実測、docs/findings/04-Script-API/736-entity-spawn-order.md）。
// この 2 つで並べると、起動をまたいでも作られた順になる。

const half = 2 ** 32;

/** Order key of a Bedrock entity ID, or undefined when the ID is not in the measured format. */
export function spawnOrderKey(id: string): readonly [number, number] | undefined {
  const value = Number(id);
  // Number is exact below 2^53, which covers 2^21 server starts.
  if (!Number.isSafeInteger(value)) return undefined;
  const high = Math.floor(value / half);
  return [-high, value - high * half];
}

/** Stable sort into creation order; items whose ID cannot be read keep their place after the ordered ones. */
export function sortBySpawnOrder<T>(items: readonly T[], id: (item: T) => string): T[] {
  const keyed = items.map((item, index) => ({item, index, key: spawnOrderKey(id(item))}));
  keyed.sort((a, b) => {
    if (!a.key || !b.key) return a.key ? -1 : b.key ? 1 : a.index - b.index;
    return a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.index - b.index;
  });
  return keyed.map(entry => entry.item);
}
