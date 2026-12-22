/** A part of `stacks[from]` to put in a slot. */
export interface ScatteredStack {from: number; amount: number; slot: number}

/**
 * Where the stacks of a `LootTable` go in an empty container: stacks are split at random while empty slots remain, and each
 * part takes a random slot. What does not fit is lost. Measured on Java 26.3: poc/container-loot-table/results.java.json.
 */
export function scatterStacks(amounts: readonly number[], size: number, random: () => number): ScatteredStack[] {
  const below = (limit: number) => Math.floor(random() * limit);
  const shuffle = <T>(list: T[]): T[] => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = below(i + 1);
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
    return list;
  };
  const parts = amounts.map((amount, from) => ({from, amount})).filter(part => part.amount > 0);
  const done = parts.filter(part => part.amount === 1), open = parts.filter(part => part.amount > 1);
  while (open.length && done.length + open.length < size) {
    const [part] = open.splice(below(open.length), 1);
    const half = 1 + below(Math.floor(part!.amount / 2));
    for (const amount of [part!.amount - half, half]) (amount > 1 && random() < 0.5 ? open : done).push({from: part!.from, amount});
  }
  const slots = shuffle(Array.from({length: size}, (_, slot) => slot));
  return shuffle([...done, ...open]).slice(0, size).map((part, index) => ({...part, slot: slots[index]!}));
}
