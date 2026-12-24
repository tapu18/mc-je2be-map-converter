import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { validateConfig } from './config.ts';
import { createConverterOs } from './converter-os.ts';
import type { GitHub } from './github.ts';
import type { WorkflowRun } from './policy.ts';
import type { State } from './state.ts';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

// Shape observed on run 51499133634: the run is `failure`, its unassigned macOS job is `cancelled` without steps.
const failedRun: WorkflowRun = { databaseId: 600, attempt: 1, headSha: 'older', event: 'push', status: 'completed', conclusion: 'failure' };
const job = (os: string, conclusion: string, steps: number) => ({ id: os === 'macos' ? 1 : 2, name: `convert / ${os}-latest`, conclusion,
  html_url: `https://github.com/owner/repo/actions/runs/600/job/${os}`, steps: Array.from({ length: steps }, () => ({})) });
const unacquired = [job('windows', 'success', 24), job('macos', 'cancelled', 0)];
const broken = [job('windows', 'success', 24), job('macos', 'failure', 9)];

function setup() {
  const state: State = { version: 1, repo: 'owner/repo', day: '', runs: 0, tasks: [] };
  const world = {
    runs: [failedRun] as WorkflowRun[], jobs: unacquired,
    note: 'The job was not acquired by Runner of type hosted even after multiple attempts',
    issues: [] as { number: number; title: string }[], comments: [] as [number, string][],
    reruns: [] as string[], created: [] as string[][], rerunFails: false, logs: [] as string[],
  };
  const github = {
    converterRuns: async () => world.runs,
    api: async (path: string) => path.includes('/annotations') ? [{ message: world.note }] : { jobs: world.jobs },
    json: async (args: string[]) => {
      const query = args[args.indexOf('--search') + 1]!.replace(' in:title', '').replaceAll('"', '');
      return world.issues.filter(item => item.title.includes(query));
    },
    issue: async (number: number) => ({ number }),
    hasMarker: async (item: { number: number }, marker: string) => world.comments.some(([n, body]) => n === item.number && body.includes(marker)),
    comment: async (number: number, body: string) => { world.comments.push([number, body]); return ''; },
    gh: async (args: string[]) => {
      if (args[1] === 'rerun') { world.reruns.push(args[2]!); if (world.rerunFails) throw new Error('offline'); return ''; }
      world.created.push(args);
      const number = 100 + world.created.length;
      world.issues.push({ number, title: args[args.indexOf('--title') + 1]! });
      return `https://github.com/owner/repo/issues/${number}\n`;
    },
  } as unknown as GitHub;
  const config = validateConfig({ repo: 'owner/repo', milestone: 'M' });
  // A new instance per poll also checks that the persisted state is enough after a restart.
  const poll = () => createConverterOs({ config, log: line => world.logs.push(line) }, github, { state, save: async () => {} }).refresh();
  return { state, world, poll };
}

it.each(['push', 'schedule'])('reruns a %s run without a macOS runner up to the attempt limit, then files it for the PM', async event => {
  const { world, poll } = setup();
  for (let attempt = 1; attempt <= 4; attempt++) {
    world.runs = [{ ...failedRun, event, attempt }];
    await poll();
    await poll(); // GitHub still reports the old attempt.
    expect(world.reruns).toHaveLength(attempt);
  }
  expect(world.created).toEqual([]);
  world.runs = [{ ...failedRun, event, attempt: 5 }];
  await poll();
  await poll();
  expect(world.reruns).toHaveLength(4);
  expect(world.created).toHaveLength(1);
  expect(world.created[0]).toEqual(expect.arrayContaining(['agent-runner Converter OS ランナー未割り当て run 600', 'type:infra', 'M']));
  expect(world.created[0]).not.toContain('status:ready');
});

it.each(['push', 'schedule'])('reruns a %s run whose steps failed once, then files a ready recovery issue once', async event => {
  const { world, poll } = setup();
  world.jobs = broken;
  world.runs = [{ ...failedRun, event }];
  await poll();
  await poll();
  expect([world.reruns, world.created]).toEqual([['600'], []]);
  world.runs = [{ ...failedRun, event, attempt: 2 }];
  await poll();
  world.issues = []; // Closed: the same run is not reported again.
  await poll();
  expect(world.reruns).toEqual(['600']);
  expect(world.created).toHaveLength(1);
  expect(world.created[0]).toEqual(expect.arrayContaining(['agent-runner Converter OS run 600', 'status:ready', 'priority:high', 'type:bug', 'M']));
  expect(world.created[0]!.join('\n')).toContain('convert / macos-latest（failure）');
});

it('still gives a step failure its one rerun after a rerun for a missing runner', async () => {
  const { world, poll } = setup();
  await poll();
  world.jobs = broken;
  world.runs = [{ ...failedRun, attempt: 2 }];
  await poll();
  expect([world.reruns, world.created]).toEqual([['600', '600'], []]);
  world.runs = [{ ...failedRun, attempt: 3 }];
  await poll();
  expect(world.created).toHaveLength(1);
});

it('treats a missing runner beside a step failure as a step failure', async () => {
  const { state, world, poll } = setup();
  world.jobs = [job('windows', 'failure', 9), job('macos', 'cancelled', 0)];
  await poll();
  expect(state.converterRecovery?.[600]?.failedAttempt).toBe(1);
});

it('waits for a newer or rerunning run and ignores failures older than a success', async () => {
  const { world, poll } = setup();
  const pending: WorkflowRun = { ...failedRun, databaseId: 601, status: 'in_progress', conclusion: null };
  world.runs = [pending, failedRun];
  await poll();
  world.runs = [{ ...pending, status: 'completed', conclusion: 'success' }, failedRun];
  await poll();
  // A manual run says nothing about the base; a superseded run is judged by the newer one.
  world.runs = [{ ...failedRun, databaseId: 603, event: 'workflow_dispatch' }, { ...failedRun, databaseId: 602, conclusion: 'success' }, { ...failedRun, conclusion: 'cancelled' }];
  await poll();
  expect([world.reruns, world.created]).toEqual([[], []]);
});

it('adds later failing runs to the open issue of the same kind, or to one naming the run', async () => {
  const { world, poll } = setup();
  world.jobs = broken;
  world.issues = [{ number: 50, title: 'agent-runner Converter OS ランナー未割り当て run 500' }, { number: 51, title: 'agent-runner Converter OS run 501' }];
  const fail = async (databaseId: number) => {
    for (const attempt of [1, 2]) { world.runs = [{ ...failedRun, databaseId, attempt }]; await poll(); }
  };
  await fail(600);
  world.issues.push({ number: 60, title: 'macOS の変換が run 700 で失敗する' });
  await fail(700);
  expect(world.created).toEqual([]);
  expect(world.comments.map(([number]) => number)).toEqual([51, 60]);
  expect(world.comments[0]![1]).toContain('/actions/runs/600');
});

it('logs a failed request and asks again only after 15 minutes', async () => {
  const { world, poll } = setup();
  world.rerunFails = true;
  await poll();
  await poll();
  expect(world.reruns).toHaveLength(1);
  expect(world.logs.at(-1)).toContain('offline');
  vi.advanceTimersByTime(15 * 60_000);
  await poll();
  expect(world.reruns).toHaveLength(2);
});
