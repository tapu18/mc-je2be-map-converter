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

/** `spawnOrderKey` as one number: undefined outside the format, NaN when the pair does not fit exactly. */
function numericKey(id: string): number | undefined {
  const key = spawnOrderKey(id);
  if (!key) return undefined;
  const value = key[0] * half + key[1];
  return Number.isSafeInteger(value) ? value : NaN;
}

/**
 * Stable sort into creation order; items whose ID cannot be read keep their place after the ordered ones.
 *
 * `@e` sorts every loaded entity on each selection, which a busy tick does hundreds of times. A comparator sort in
 * script cost BDS about 0.4 s per tick with 760 entities and 164 selections (#1281), so the distinct numeric keys go
 * through the typed array's built-in sort instead.
 */
export function sortBySpawnOrder<T>(items: readonly T[], id: (item: T) => string): T[] {
  const keys = new Float64Array(items.length);
  const byKey = new Map<number, T>();
  const rest: T[] = [];
  let n = 0;
  for (const item of items) {
    const key = numericKey(id(item));
    if (key === undefined) rest.push(item);
    else if (Number.isNaN(key) || byKey.has(key)) return sortByKeyPairs(items, id);
    else { byKey.set(key, item); keys[n++] = key; }
  }
  const sorted = keys.subarray(0, n).sort();
  const out = new Array<T>(items.length);
  for (let i = 0; i < n; i++) out[i] = byKey.get(sorted[i]!)!;
  for (let i = 0; i < rest.length; i++) out[n + i] = rest[i]!;
  return out;
}

/** The same order when two items share an ID or a key needs more than 53 bits. */
function sortByKeyPairs<T>(items: readonly T[], id: (item: T) => string): T[] {
  const keyed = items.map((item, index) => ({item, index, key: spawnOrderKey(id(item))}));
  keyed.sort((a, b) => {
    if (!a.key || !b.key) return a.key ? -1 : b.key ? 1 : a.index - b.index;
    return a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.index - b.index;
  });
  return keyed.map(entry => entry.item);
}
