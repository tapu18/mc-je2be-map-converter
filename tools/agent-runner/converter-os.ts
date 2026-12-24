import { latestBaseRun, recoveryIssueFor, runnerNotAcquired, unacquiredRunnerMaxAttempt } from './policy.ts';
import type { Issue, JobDetails, WorkflowRun } from './policy.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Store } from './state.ts';

interface RunJob extends JobDetails { id: number; name: string; html_url: string }

const passed = ['success', 'skipped', 'neutral'];
// Unlike ci.yml (isBaseEvent), the nightly run counts too: it runs the same jobs as a push.
const isWatched = (event: string) => event === 'push' || event === 'schedule';
const titlePrefix = { failure: 'agent-runner Converter OS run', unacquired: 'agent-runner Converter OS ランナー未割り当て run' };

/**
 * Watches the push and nightly runs of converter-os.yml on the base (#1296): reruns failed jobs and files issues.
 * It never stops merges: macOS runners can be unavailable for hours, and PRs already run the Windows job.
 */
export function createConverterOs({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { state, save }: Pick<Store, 'state' | 'save'>) {
  const { api, comment, converterRuns, gh, hasMarker, issue, json } = github;

  const failedJobs = async (runId: number) => {
    const { jobs } = await api<{ jobs: RunJob[] }>(`repos/${config.repo}/actions/runs/${runId}/jobs?per_page=100`);
    const failed = jobs.filter(job => !passed.includes(job.conclusion ?? ''));
    let unacquired = failed.length > 0;
    for (const job of failed) {
      // Annotations matter only for a job without steps, so ask for them only then.
      unacquired &&= !(job.steps ?? []).length &&
        runnerNotAcquired(job, await api<{ message?: string }[]>(`repos/${config.repo}/check-runs/${job.id}/annotations`));
    }
    return { failed, kind: unacquired ? 'unacquired' as const : 'failure' as const };
  };

  const fileIssue = async (run: WorkflowRun, id: number, kind: keyof typeof titlePrefix, failed: RunJob[]): Promise<number> => {
    const summary = `${config.base} の ${run.event} の Converter OS が、` + (kind === 'unacquired'
      ? `試行 ${run.attempt} までランナーを割り当てられずに失敗しました。コードの失敗ではありません。` : '再実行後も失敗しています。') +
      `\n\n- Run: https://github.com/${config.repo}/actions/runs/${id}\n- Commit: \`${run.headSha}\`\n- 試行: ${run.attempt}\n` +
      failed.map(job => `- ジョブ: ${job.name}（${job.conclusion}）${job.html_url}\n`).join('');
    const search = (query: string) => json<Pick<Issue, 'number' | 'title'>[]>(['issue', 'list', '--state', 'open',
      '--search', `${query} in:title`, '--limit', '100', '--json', 'number,title']);
    // Merges continue while Converter OS is red, so later runs fail for the same reason: collect them in one open issue.
    const existing = recoveryIssueFor(await search(String(id)), id) ??
      (await search('"agent-runner Converter OS"')).filter(item => item.title.startsWith(`${titlePrefix[kind]} `))
        .sort((a, b) => a.number - b.number)[0]?.number;
    if (existing !== undefined) {
      const marker = `<!-- agent-runner-converter-os:${id} -->`;
      if (!await hasMarker(await issue(existing), marker)) await comment(existing, `${marker}\n${summary}`);
      return existing;
    }
    // A worker cannot provide a runner, so the PM decides what to do with an unacquired run.
    const [criteria, labels] = kind === 'unacquired'
      ? [`- ${config.base} の Converter OS の、この実行以降の push・schedule 実行で、すべてのジョブが成功したことを確かめる。`, ['type:infra']]
      : ['- 修正ブランチで `gh workflow run converter-os.yml --ref <ブランチ>` を流し、`convert / windows-latest` と `convert / macos-latest` が成功する（PR のチェックは Windows だけ）。',
        ['status:ready', 'priority:high', 'type:bug']];
    const url = (await gh(['issue', 'create', '--title', `${titlePrefix[kind]} ${id}`,
      '--body', `${summary}\nこの失敗では自動マージを止めません（docs/agent-runner.md）。\n\n## 完了条件\n\n${criteria}`,
      ...labels.flatMap(label => ['--label', label]),
      ...(config.milestones ? ['--milestone', config.milestones[0]!] : [])])).trim();
    const number = Number(/\/issues\/(\d+)$/.exec(url)?.[1]);
    if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Cannot read the issue number for Converter OS run ${id}`);
    return number;
  };

  const check = async () => {
    const runs = (await converterRuns()).filter(run => isWatched(run.event));
    const run = latestBaseRun(runs, isWatched);
    // A newer run or a rerun will decide. Rerunning an older one now would also cancel a newer run
    // of the same event, because the workflow uses cancel-in-progress.
    if (!run || runs.slice(0, runs.indexOf(run)).some(newer => newer.status !== 'completed')) return;
    const id = run.databaseId, attempt = run.attempt;
    if (!id || !attempt || passed.includes(run.conclusion ?? '')) return;
    const recovery = ((state.converterRecovery ??= {})[id] ??= {});
    // One report per run, even after the issue is closed: later runs report a failure that persists.
    if (recovery.issue !== undefined) return;
    // The API may report the old attempt for a while after a request; ask again only after 15 minutes.
    if (recovery.requested?.attempt === attempt && Date.now() - recovery.requested.at < 15 * 60_000) return;

    const { failed, kind } = await failedJobs(id);
    // A failure that ran steps gets one rerun, whichever attempt it first appears in.
    const giveUp = kind === 'unacquired' ? attempt >= unacquiredRunnerMaxAttempt
      : recovery.failedAttempt !== undefined && attempt > recovery.failedAttempt;
    if (giveUp) {
      recovery.issue = await fileIssue(run, id, kind, failed);
      await save();
      log(`${config.base} の ${run.event} Converter OS run ${id} が再実行後も失敗。Issue #${recovery.issue}（自動マージは止めません）`);
      return;
    }
    // Persist before invoking gh: a lost response can still mean the rerun was accepted.
    recovery.requested = { attempt, at: Date.now() };
    if (kind === 'failure') recovery.failedAttempt = attempt;
    await save();
    log(`${config.base} の ${run.event} Converter OS run ${id} の試行 ${attempt} が${kind === 'unacquired' ? 'ランナー未割り当てで' : ''}失敗。失敗ジョブを再実行します`);
    await gh(['run', 'rerun', String(id), '--failed']);
  };

  return {
    /** Runs once per tick. Errors are only logged; the next tick retries. */
    refresh: async () => {
      try { await check(); }
      catch (error) { log(`${config.base} の Converter OS の確認・再実行に失敗しました。次の巡回で確かめます: ${String(error)}`); }
    },
  };
}
