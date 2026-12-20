import { managerDue } from './manager.ts';
import { urgencyReasons } from './manager-run.ts';
import { assertState, readSavedState, readState } from './state.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';

/** `--report`: prints the recorded launches and limits as JSON lines. */
export async function printReport({ config, stateDir }: Context, { prs }: GitHub): Promise<void> {
  const state = await readState(stateDir);
  assertState(state, config.repo);
  for (const task of state.tasks) {
    const pulls = await prs(task);
    const launches = task.launches ?? [];
    console.log(JSON.stringify({ issue: task.issue, launches: launches.length, legacyAttempts: task.launches ? undefined : task.attempts, merged: pulls.some(pr => pr.state === 'MERGED'), missingPrCi: task.missingPrCi, runs: launches.map(run => ({ ...run, durationMs: run.finishedAt === undefined ? null : run.finishedAt - run.startedAt })) }));
  }
  for (const [agent, limit] of Object.entries(state.limits ?? {})) {
    console.log(JSON.stringify({ limit: agent, until: new Date(limit.until).toISOString(), active: limit.until > Date.now(), message: limit.message }));
  }
}

// Dry-run neither takes the lock nor creates state, claims, worktrees or CLI sessions.
export async function dryRun(context: Context, github: GitHub): Promise<void> {
  const { config, log, stateDir } = context;
  const { eligible, ready } = github;
  log(`dry-run: ${config.repo}, ${config.agent}, base=${config.base}, autoMerge=${config.autoMerge}, maxParallel=${config.maxParallel}`);
  log(`milestones: ${config.milestones ? config.milestones.join(', ') : '(all)'}`);
  log(`PM: ${config.manager.enabled ? `${config.manager.agent}, interval=${config.manager.intervalSeconds}s, idle=${config.manager.runWhenIdle}, urgent=${config.manager.runWhenUrgent}, min interval=${config.manager.minIntervalSeconds}s, daily limit=${config.manager.maxRunsPerDay}` : 'disabled'}`);
  let idle = true;
  for (const item of await ready()) {
    const ok = await eligible(item);
    if (ok) idle = false;
    log(`#${item.number} ${ok ? 'eligible' : 'skip'} ${item.title}`);
  }
  if (config.manager.enabled) {
    const saved = await readSavedState(stateDir);
    const manager = saved?.manager;
    // A worker task that still needs a launch keeps the runner busy, as in the real tick.
    if (saved?.tasks.some(task => task.phase === 'claiming' || task.phase === 'working')) idle = false;
    const now = Date.now();
    if (!manager) log('PM 判定: 起動記録なし。次の巡回で起動対象');
    else {
      const reasons = await urgencyReasons(context, github, manager.lastFinishedAt ?? manager.lastStartedAt);
      for (const reason of reasons) log(`PM 前倒し理由: ${reason}`);
      const elapsed = now - Math.max(manager.lastStartedAt, manager.lastFinishedAt ?? 0);
      const verdict = !managerDue(config.manager, manager, now, idle, reasons.length > 0)
        ? (reasons.length && config.manager.runWhenUrgent ? '前倒し理由あり。最短間隔または日次上限のため待機' : '待機')
        : elapsed >= config.manager.intervalSeconds * 1000 ? '定期巡回で起動対象'
        : idle && config.manager.runWhenIdle ? '着手可能な作業なしで起動対象' : '前倒しで起動対象';
      log(`PM 判定: ${verdict}`);
    }
  }
}
