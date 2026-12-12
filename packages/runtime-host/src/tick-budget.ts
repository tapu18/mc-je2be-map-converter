// Leave a margin below BDS's normal 10,000 ms watchdog hang threshold, including cold function decoding (#682).
export const tickTimeBudgetMs = 1000;

export function tickDeadline(start: number, now: () => number = Date.now): () => boolean {
  return () => now() - start >= tickTimeBudgetMs;
}
