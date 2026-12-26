import { actionsRun, checkPending, latestChecks } from './checks.ts';
import { checksFailed, fullPrLabel, fullQueueJob, fullQueueResult, fullTurnContext, fullTurnText, hasLabel } from './policy.ts';
import type { BaseCi } from './base-ci.ts';
import type { Context } from './context.ts';
import type { GitHub, OpenPullRequest } from './github.ts';
import type { Store } from './state.ts';

/** PRs that may run every server test at the same time. Each uses up to 19 of the 20 Actions runners. */
export const fullPrLimit = 2;
/** The Actions API may report the old attempt for a while after a rerun request. */
const rerunLagMs = 15 * 60_000;
/** Far longer than any run. Frees the turn of a run that can no longer be read. */
const turnMaxMs = 6 * 60 * 60_000;

type Run = { status: string; run_attempt: number };
type Candidate = { pr: OpenPullRequest; run: number; since: number; waiting: boolean };

/** Gives open PRs their turns to run every server test, the longest waiting first (#1689). */
export function createFullQueue({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { state, save }: Pick<Store, 'state' | 'save'>, baseCi: Pick<BaseCi, 'blocks'>) {
  const { api, gh, openPrs } = github;
  const readRun = (id: number | string) => api<Run>(`repos/${config.repo}/actions/runs/${id}`);

  /** Free the turns whose attempt ended, or whose rerun never started. */
  const releaseTurns = async () => {
    const turns = state.fullTurns ??= {};
    for (const [id, turn] of Object.entries(turns)) {
      const age = Date.now() - turn.at;
      if (age < turnMaxMs) {
        const run = await readRun(id);
        if (run.run_attempt >= turn.attempt ? run.status !== 'completed' : age < rerunLagMs) continue;
      }
      delete turns[id];
      await save();
    }
    return turns;
  };

  const candidate = (pr: OpenPullRequest): Candidate | undefined => {
    // Conflicts and other failures need a push, and the pushed head queues again.
    if (pr.mergeStateStatus === 'DIRTY' || checksFailed(pr)) return undefined;
    const checks = latestChecks(pr.statusCheckRollup).filter(check => check.workflowName === 'CI');
    const result = fullQueueResult(pr);
    const waiting = result === 'waiting';
    // Labelled after its CI had started: that CI ran only the smoke tests. A draft is left to its worker.
    if (!waiting && (result || pr.isDraft || !hasLabel(pr, fullPrLabel))) return undefined;
    if (checks.some(checkPending)) return undefined; // `gh run rerun` needs a completed run.
    const run = Math.max(0, ...checks.map(check => actionsRun(check, config.repo) ?? 0));
    const ended = checks.filter(check => !waiting || check.name === fullQueueJob).map(check => Date.parse(check.completedAt ?? '') || 0);
    return run ? { pr, run, since: Math.max(...ended), waiting } : undefined;
  };

  const start = async ({ pr, run: id, waiting }: Candidate, turns: NonNullable<Store['state']['fullTurns']>) => {
    const run = await readRun(id);
    if (run.status !== 'completed') return;
    if (!waiting) {
      // The rerun would use the workflow of the old merge commit. Take in the base first; the new head then queues.
      const { behind_by } = await api<{ behind_by: number }>(`repos/${config.repo}/compare/${encodeURIComponent(pr.baseRefName)}...${pr.headRefOid}`);
      if (behind_by > 0) {
        if (config.autoMerge && baseCi.blocks(pr.number)) return;
        log(`PR #${pr.number}: ${fullPrLabel} の全件が未実行。${pr.baseRefName} を取り込んで CI を始めます`);
        await gh(['pr', 'update-branch', String(pr.number)]);
        return;
      }
    }
    const attempt = run.run_attempt + 1;
    // Persist before the requests: a lost response can still mean the rerun was accepted.
    turns[id] = { pr: pr.number, attempt, at: Date.now() };
    await save();
    await api(`repos/${config.repo}/statuses/${pr.headRefOid}`, '-f', 'state=success', '-f', `context=${fullTurnContext}`, '-f', `description=${fullTurnText(id, attempt)}`);
    await gh(['run', 'rerun', String(id), ...(waiting ? ['--failed'] : [])]);
    log(`PR #${pr.number}: 全件の順番が来たので run ${id} の試行 ${attempt} を始めます（${Object.keys(turns).length}/${fullPrLimit}）`);
  };

  return {
    /** Failures here are logged; the queue is read again on the next poll. */
    refresh: async (): Promise<void> => {
      try {
        const turns = await releaseTurns();
        const queue = (await openPrs()).flatMap(pr => candidate(pr) ?? []).filter(({ run }) => !turns[run])
          .sort((a, b) => a.since - b.since || a.pr.number - b.pr.number);
        const left: number[] = [];
        for (const entry of queue) {
          if (Object.keys(turns).length >= fullPrLimit) { left.push(entry.pr.number); continue; }
          try { await start(entry, turns); }
          catch (error) { log(`PR #${entry.pr.number}: 全件を始められません。次の巡回以降にやり直します: ${String(error)}`); }
        }
        if (left.length) log(`全件の順番待ち: ${left.map(number => `PR #${number}`).join('、')}（実行中 ${Object.values(turns).map(turn => `PR #${turn.pr}`).join('、')}）`);
      } catch (error) { log(`全件の順番を確認できません: ${String(error)}`); }
    },
  };
}
