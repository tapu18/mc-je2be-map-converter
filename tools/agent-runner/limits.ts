import { limitResetAt, usageLimit } from './agent.ts';
import type { Agent } from './agent.ts';
import { CommandError } from './process.ts';
import type { Context } from './context.ts';
import type { Store } from './state.ts';

export type Limits = ReturnType<typeof createLimits>;

/** Holds per CLI after a quota or a failure before work, shared by workers and PM. */
export function createLimits({ config, log }: Pick<Context, 'config' | 'log'>, { state, save }: Pick<Store, 'state' | 'save'>) {
  const limited = (agent: Agent) => {
    const limit = state.limits?.[agent];
    return limit && limit.until > Date.now() ? limit : undefined;
  };
  // Parallel workers of one CLI can fail together: a vaguer failure must not shorten a known hold.
  const hold = (agent: Agent, next: { until: number; message: string; kind: 'quota' | 'failure' }) => {
    const current = limited(agent);
    if (!current || current.until < next.until) (state.limits ??= {})[agent] = next;
    return limited(agent)?.until ?? next.until;
  };
  // A quota is an account condition, not a broken setup or the task's fault: record it,
  // refund the launch and keep the runner alive for other CLIs and later ticks.
  const recordLimit = async (agent: Agent, logfile: string, error: unknown) => {
    if (!(error instanceof CommandError) || error.exitCode === null) return false;
    const message = await usageLimit(logfile);
    if (!message) return false;
    const now = Date.now();
    const reset = limitResetAt(message, now);
    // One minute of slack: reset clocks are minute-rounded.
    const until = hold(agent, { until: reset !== undefined && reset > now ? reset + 60_000 : now + config.limitWaitSeconds * 1000,
      message: message.slice(0, 500), kind: 'quota' });
    await save();
    log(`${agent} の使用量の上限: ${new Date(until).toISOString()} まで ${agent} の起動を見送ります`);
    return true;
  };
  // An unrecognized failure before work may be an unknown quota message or an outage:
  // wait instead of exiting, so the runner survives until the condition clears.
  const holdAfterFailure = async (agent: Agent, message: string) => {
    const until = hold(agent, { until: Date.now() + config.limitWaitSeconds * 1000, message: message.slice(0, 500), kind: 'failure' });
    await save();
    log(`${agent} が作業前に失敗: ${new Date(until).toISOString()} まで ${agent} の起動を見送ります。続く場合は設定とログを確認してください`);
  };
  const holdReason = (agent: Agent) => limited(agent)?.kind === 'failure' ? '起動失敗のため' : '使用量の上限で';
  return { limited, recordLimit, holdAfterFailure, holdReason };
}
