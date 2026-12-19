import { defaultExecutionBudget, describeBudget, type CommandResult, type ExecutionBudget } from "@je2be/core/host";

// Leave a margin below BDS's normal 10,000 ms watchdog hang threshold, including cold function decoding (#682).
export const tickTimeBudgetMs = 1000;

export function tickDeadline(start: number, now: () => number = Date.now): () => boolean {
  return () => now() - start >= tickTimeBudgetMs;
}

/**
 * `#minecraft:load` runs once, before the first tick, so the 50 ms tick that sized the default 250 branches does not
 * bound it (#873). 10,000 is the default from before #682.
 */
export const loadExecutionBudget: ExecutionBudget = {...defaultExecutionBudget, branches: 10000};

/** Half of BDS's 10,000 ms hang threshold. The rest is for the first state commit, which runs in the same script turn. */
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
