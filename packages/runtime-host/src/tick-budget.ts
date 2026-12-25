import { describeBudget, type CommandResult } from "@je2be/core/host";

/**
 * One tick of the runtime. A button can make a map rebuild a room with thousands of `fill` and `clone` lines in one tick,
 * which must complete also on a slow device (#1511). BDS's watchdog stops the server when the script callbacks of one tick
 * take 10,000 ms together, so this leaves room for the launches below, a long last command and the state commit.
 */
export const tickTimeBudgetMs = 4000;

export function tickDeadline(start: number, now: () => number = Date.now): () => boolean {
  return () => now() - start >= tickTimeBudgetMs;
}

/** One launch outside the runtime's tick: a command block, an event or a click. Several can share a game tick, and the watchdog adds them up (#1511). */
export const launchTimeBudgetMs = 1000;

export function launchDeadline(start: number): () => boolean {
  return () => Date.now() - start >= launchTimeBudgetMs;
}

/** `#minecraft:load` runs once, before the first tick, so it may take longer than one (#873). Half of BDS's 10,000 ms hang threshold. The rest is for the first state commit, which runs in the same script turn. */
export const loadTimeBudgetMs = 5000;

export function loadDeadline(start: number, now: () => number = Date.now): () => boolean {
  return () => now() - start >= loadTimeBudgetMs;
}

/** Why a safety budget stopped a command, or undefined when none did. */
export function budgetFailure(result: CommandResult): string | undefined {
  // Name the function line, the counts and the line that stopped it (#681).
  return "budget" in result ? `${result.error} at ${describeBudget(result.budget)}` : undefined;
}

/** A command stopped halfway. The state it left must not be committed, so the runtime has to stop (#873). */
export class BudgetError extends Error {}

export function throwOnBudget(source: string, result: CommandResult): void {
  const failure = budgetFailure(result);
  if (failure !== undefined) throw new BudgetError(`${source}: ${failure}`);
}
