import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Check } from './checks.ts';
import { validateConfig } from './config.ts';
import { createFullQueue } from './full-queue.ts';
import type { GitHub, OpenPullRequest } from './github.ts';
import { canMerge, fullPrLabel, fullQueueJob } from './policy.ts';
import type { Issue, PullRequest } from './policy.ts';
import type { State } from './state.ts';

const start = Date.parse('2026-12-26T00:00:00Z');
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(start); });
afterEach(() => { vi.useRealTimers(); });

const check = (run: number, job: number, name: string, conclusion: string, minute = 0): Check => ({
  name, workflowName: 'CI', status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion,
  completedAt: new Date(start + minute * 60_000).toISOString(), detailsUrl: `https://github.com/owner/repo/actions/runs/${run}/job/${job}`,
});
/** A PR whose first attempt ran `check` and stopped at the queue. PR n has run 100 + n. */
const waitingPr = (number: number, minute: number): OpenPullRequest => ({
  number, isDraft: false, baseRefName: 'main', headRefOid: `head${number}`, mergeStateStatus: 'UNSTABLE', labels: [{ name: fullPrLabel }],
  statusCheckRollup: [check(100 + number, 1, 'check', 'SUCCESS', 60), check(100 + number, 2, fullQueueJob, 'FAILURE', minute),
    check(100 + number, 3, 'servers / result', 'SKIPPED', minute)],
});

function setup(...pulls: OpenPullRequest[]) {
  const state: State = { version: 1, repo: 'owner/repo', day: '', runs: 0, tasks: [] };
  const world = {
    pulls, behindBy: 0, baseRed: false, rerunFails: false, logs: [] as string[], calls: [] as string[][],
    runs: Object.fromEntries(pulls.map(pr => [100 + pr.number, { status: 'completed', run_attempt: 1 }])) as Record<string, { status: string; run_attempt: number }>,
  };
  const github = {
    openPrs: async () => world.pulls,
    api: async (path: string, ...args: string[]) => {
      if (path.includes('/compare/')) return { behind_by: world.behindBy };
      if (path.includes('/statuses/')) { world.calls.push(['status', path.split('/').at(-1)!, ...args.filter(arg => arg !== '-f')]); return {}; }
      return { ...world.runs[path.split('/').at(-1)!]! };
    },
    gh: async (args: string[]) => {
      world.calls.push(args);
      if (args[1] === 'rerun' && world.rerunFails) throw new Error('offline');
      return '';
    },
  } as unknown as GitHub;
  const config = validateConfig({ repo: 'owner/repo' });
  // A new instance per poll also checks that the persisted state is enough after a restart.
  const poll = () => createFullQueue({ config, log: line => world.logs.push(line) }, github, { state, save: async () => {} }, { blocks: () => world.baseRed }).refresh();
  const reruns = () => world.calls.filter(call => call[1] === 'rerun').map(call => call.slice(2).join(' '));
  /** GitHub starts, then ends, the requested attempt. */
  const begin = (pr: number) => { world.runs[100 + pr] = { status: 'in_progress', run_attempt: 2 }; };
  const finish = (pr: number, conclusion = 'SUCCESS') => {
    world.runs[100 + pr] = { status: 'completed', run_attempt: 2 };
    world.pulls.find(({ number }) => number === pr)!.statusCheckRollup.push(check(100 + pr, 12, fullQueueJob, 'SUCCESS'), check(100 + pr, 13, 'servers / result', conclusion));
  };
  return { state, world, poll, reruns, begin, finish };
}

it('runs at most two full PRs at once and starts the rest in the order they began to wait', async () => {
  const { world, poll, reruns, begin, finish } = setup(waitingPr(1, 30), waitingPr(2, 10), waitingPr(3, 20), waitingPr(4, 40));
  await poll();
  expect(reruns()).toEqual(['102 --failed', '103 --failed']);
  // The turn names the attempt, so that rerunning by hand cannot skip the queue.
  expect(world.calls[0]).toEqual(['status', 'head2', 'state=success', 'context=ci:full turn', 'description=run 102 attempt 2']);
  expect(world.logs.at(-1)).toBe('全件の順番待ち: PR #1、PR #4（実行中 PR #2、PR #3）');
  await poll(); // GitHub still reports the old attempts.
  begin(2); begin(3);
  await poll();
  expect(reruns()).toHaveLength(2);
  finish(3, 'FAILURE'); // A failed full run frees its place too.
  await poll();
  await poll();
  expect(reruns().slice(2)).toEqual(['101 --failed']);
  begin(1); finish(2);
  await poll();
  expect(reruns().slice(3)).toEqual(['104 --failed']);
  begin(4); finish(1); finish(4);
  await poll();
  expect(reruns()).toHaveLength(4);
});

it('leaves check to finish first and never starts a PR that needs a push', async () => {
  const running = waitingPr(1, 0), conflict = waitingPr(2, 0), broken = waitingPr(3, 0), smoke = waitingPr(4, 0);
  running.statusCheckRollup[0] = check(101, 1, 'check', '');
  conflict.mergeStateStatus = 'DIRTY';
  broken.statusCheckRollup[0] = check(103, 1, 'check', 'FAILURE');
  smoke.labels = [];
  smoke.statusCheckRollup = [check(104, 1, 'check', 'SUCCESS'), check(104, 2, fullQueueJob, 'SKIPPED')];
  const { world, poll, reruns } = setup(running, conflict, broken, smoke);
  await poll();
  expect(world.calls).toEqual([]);
  running.statusCheckRollup[0] = check(101, 1, 'check', 'SUCCESS');
  await poll();
  expect(reruns()).toEqual(['101 --failed']);
});

it('retries a rerun that never started after 15 minutes, holding its place meanwhile', async () => {
  const { state, world, poll, reruns } = setup(waitingPr(1, 0));
  world.rerunFails = true;
  await poll();
  expect(world.logs.at(-1)).toContain('全件を始められません');
  vi.setSystemTime(start + 14 * 60_000);
  await poll();
  expect(reruns()).toHaveLength(1);
  vi.setSystemTime(start + 15 * 60_000);
  world.rerunFails = false;
  await poll();
  expect(reruns()).toHaveLength(2);
  expect(state.fullTurns).toMatchObject({ 101: { pr: 1, attempt: 2 } });
});

it('runs everything for a PR labelled after its CI had started', async () => {
  const pr = waitingPr(1, 0);
  pr.statusCheckRollup = [check(101, 1, 'check', 'SUCCESS'), check(101, 2, fullQueueJob, 'SKIPPED'), check(101, 3, 'servers / result', 'SUCCESS')];
  const { world, poll } = setup(pr);
  world.behindBy = 1;
  world.baseRed = true;
  await poll();
  expect(world.calls).toEqual([]);
  world.baseRed = false;
  await poll();
  expect(world.calls).toEqual([['pr', 'update-branch', '1']]);
  world.behindBy = 0;
  await poll();
  expect(world.calls.slice(1)).toEqual([expect.arrayContaining(['description=run 101 attempt 2']), ['run', 'rerun', '101']]);
});

it('merges a ci:full PR only after its full run had its turn and succeeded', () => {
  const issue: Issue = { number: 7, title: '', body: '', state: 'OPEN', labels: [], comments: [] };
  const merges = (conclusion: string | undefined, runConclusion = 'success', labels = [{ name: fullPrLabel }]) => {
    const pr: PullRequest = { ...waitingPr(1, 0), labels, state: 'OPEN', headRefName: 'x', mergeStateStatus: 'CLEAN', reviewDecision: '', closingIssuesReferences: [{ number: 7 }],
      statusCheckRollup: [check(101, 1, 'check', 'SUCCESS'), check(101, 3, 'servers / result', 'SUCCESS'), ...(conclusion === undefined ? [] : [check(101, 2, fullQueueJob, conclusion)])] };
    return canMerge(issue, pr, 'main', [{ headSha: 'head1', event: 'pull_request', status: 'completed', conclusion: runConclusion }]);
  };
  expect(merges('SUCCESS')).toBe(true);
  // Waiting, running, only the smoke tests, and a CI from before the queue existed.
  expect([merges('FAILURE', 'failure'), merges('FAILURE'), merges(''), merges('SKIPPED'), merges(undefined)]).toEqual([false, false, false, false, false]);
  expect([merges('SKIPPED', 'success', []), merges('FAILURE', 'failure', [])]).toEqual([true, false]);
});
