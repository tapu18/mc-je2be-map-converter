import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateConfig } from './config.ts';
import { createFullCi, fullIntervalMs, fullRunsPerDay } from './full-ci.ts';
import type { GitHub } from './github.ts';
import { activeClaims } from './policy.ts';
import type { State } from './state.ts';

type Run = { databaseId: number; attempt: number; headSha: string; event: string; status: string; conclusion: string | null; createdAt: string };
type Item = { number: number; title: string; body: string; state: string; author: { login: string }; createdAt: string; closedAt: string | null; labels: string[]; milestone: { title: string } | null;
  comments: { body: string; author: { login: string }; viewerDidAuthor: boolean }[] };
const config = validateConfig({ repo: 'owner/repo', milestone: ['段階1', '横断'] });
const good = 'a'.repeat(40), bad = 'b'.repeat(40), later = 'c'.repeat(40);
const run = (databaseId: number, rest: Partial<Run> = {}): Run => ({ databaseId, attempt: 2, headSha: bad, event: 'schedule', status: 'completed',
  conclusion: 'failure', createdAt: `2026-12-24T0${databaseId % 10}:00:00Z`, ...rest });
const fail = (...tests: string[]) => tests.map(test => `2026-12-24T00:00:00.0000000Z  FAIL  ${test} (initial run, 1st retry)`).join('\n');
const A = 'poc/a/a.servers.test.ts > works', B = 'packages/bridge/src/b.servers.test.ts > converts';

function setup(runs: Run[], logs: Record<number, string>) {
  const issues: Item[] = [];
  const calls: string[][] = [], messages: string[] = [];
  const state: State = { version: 1, repo: 'owner/repo', day: '', runs: 0, tasks: [] };
  const world = { runs, logs, issues, calls, messages, state, offline: false, changed: ['packages/core/src/index.ts'] };
  const value = (args: string[], name: string) => args[args.indexOf(name) + 1]!;
  const github = {
    json: async (args: string[]) => {
      if (world.offline) throw new Error('offline');
      if (args[0] === 'run' && args[1] === 'list') {
        expect(value(args, '--branch')).toBe('main');
        return world.runs.filter(({ event }) => event === value(args, '--event'));
      }
      // One failed job per run; its log is keyed by the run ID.
      if (args[0] === 'run') return { jobs: [{ databaseId: 1, name: 'check', conclusion: 'success', url: '' },
        { databaseId: Number(args[2]), name: 'servers / mixed-1', conclusion: 'failure', url: `https://github.com/owner/repo/actions/runs/${args[2]}/job/9` },
        { databaseId: 2, name: 'servers / result', conclusion: 'failure', url: '' }] };
      const view = (item: Item) => ({ ...item, labels: item.labels.map(name => ({ name })) });
      if (args[1] === 'view') return view(issues.find(({ number }) => number === Number(args[2]))!);
      const search = value(args, '--search');
      const term = search.startsWith('"') ? search.split('"')[1]! : search.split(' ')[0]!;
      const text = (item: Item) => search.endsWith('in:title') ? item.title : [item.title, item.body, ...item.comments.map(({ body }) => body)].join('\n');
      return issues.filter(item => text(item).includes(term) && (value(args, '--state') === 'all' || item.state === 'OPEN')).map(view);
    },
    jobLog: async (id: number) => world.logs[id] ?? '',
    git: async (args: string[]) => {
      if (args[0] === 'diff') { calls.push(['git', ...args]); return world.changed.map(path => `${path}\0`).join(''); }
      calls.push(['git', ...args]); return 'b1b1b1b Merge pull request #12\na2a2a2a Merge pull request #11\n'; },
    gh: async (args: string[]) => {
      calls.push(args);
      if (args[1] !== 'create') return '';
      const number = 100 + issues.length;
      issues.push({ number, title: value(args, '--title'), body: value(args, '--body'), state: 'OPEN', author: { login: 'runner' }, closedAt: null, comments: [],
        createdAt: new Date().toISOString(), milestone: { title: '段階1' },
        labels: args.filter((_, index) => args[index - 1] === '--label') });
      expect(value(args, '--milestone')).toBe('段階1');
      return `https://github.com/owner/repo/issues/${number}\n`;
    },
    comment: async (number: number, body: string) => {
      issues.find(item => item.number === number)!.comments.push({ body, author: { login: 'runner' }, viewerDidAuthor: true });
      return '';
    },
    isTrusted: async ({ author }: { author: { login: string } | null }) => author?.login !== 'stranger',
    claimsOf: async ({ comments }: Item) => activeClaims(comments),
    hasMarker: async ({ comments }: Item, marker: string) => comments.some(({ body, author }) => body.includes(marker) && author.login !== 'stranger'),
  } as unknown as GitHub;
  const fullCi = createFullCi({ config, log: message => { messages.push(message); } }, github, { state, save: async () => {} });
  return Object.assign(world, { fullCi });
}

/** An issue somebody other than the runner filed before the runs. */
const filedBy = (login: string, number: number, title: string, rest: Partial<Item> = {}): Item => ({ number, title, body: '', state: 'OPEN',
  author: { login }, createdAt: '2026-12-23T00:00:00Z', closedAt: null, labels: [], milestone: null, comments: [], ...rest });
const mark = (test: string) => `<!-- agent-runner-failed-test: ${test} -->`;

// Just after the runs above, so that the recovery tests never start a new run.
beforeEach(() => { vi.useFakeTimers({ now: Date.parse('2026-12-24T04:30:00Z'), toFake: ['Date'] }); });
afterEach(() => { vi.useRealTimers(); });

describe('scheduled full runs (#1343)', () => {
  it('requests one rerun and files nothing until it finishes', async () => {
    const w = setup([run(51, { attempt: 1 }), run(50, { conclusion: 'success', headSha: good })], { 51: fail(A) });
    await w.fullCi.refresh();
    await w.fullCi.refresh(); // GitHub still reports the first attempt.
    w.runs[0] = run(51, { status: 'in_progress', conclusion: null });
    await w.fullCi.refresh();
    expect(w.calls).toEqual([['run', 'rerun', '51', '--failed']]);
    w.runs[0] = run(51, { conclusion: 'success' });
    await w.fullCi.refresh();
    expect(w.issues).toEqual([]);
  });

  it('files the failed tests with the commit range since the last green full run', async () => {
    const w = setup([run(52), run(51, { conclusion: 'cancelled' }), run(50, { conclusion: 'success', headSha: good })], { 52: fail(A, B, A) });
    await w.fullCi.refresh();
    await w.fullCi.refresh();
    expect(w.issues).toHaveLength(1);
    const [item] = w.issues;
    expect(item!.title).toBe(`agent-runner full CI run 52: ${A} ほか 1 件`);
    expect(item!.labels).toEqual(['status:ready', 'priority:high', 'type:bug']);
    for (const text of [`\`${A}\``, `\`${B}\``, '/actions/runs/52/job/9', '/actions/runs/50', `compare/${good}...${bad}`, 'a2a2a2a Merge pull request #11', '自動マージは止めていません'])
      expect(item!.body).toContain(text);
    expect(w.calls.find(call => call[0] === 'git')).toContain(`${good}..${bad}`);
    expect(w.state.fullRecovery?.[52]?.issues).toEqual([100]);
  });

  it('appends to the open issue while the same test keeps failing and files only new failures', async () => {
    const w = setup([run(52), run(50, { conclusion: 'success', headSha: good })], { 52: fail(A) });
    await w.fullCi.refresh();
    w.runs.unshift(run(53, { headSha: later }));
    w.logs[53] = fail(A, B);
    await w.fullCi.refresh();
    await w.fullCi.refresh();
    expect(w.issues.map(({ title }) => title)).toEqual([`agent-runner full CI run 52: ${A}`, `agent-runner full CI run 53: ${B}`]);
    expect(w.issues[0]!.comments).toHaveLength(1);
    expect(w.issues[0]!.comments[0]!.body).toContain('/actions/runs/53');
    expect(w.issues[0]!.comments[0]!.body).not.toContain(B);
    // The range still starts at the last green run, not at the previous red one.
    expect(w.issues[1]!.body).toContain(`compare/${good}...${later}`);
    // Losing the state after writing does not repeat the comment or the issue.
    w.state.fullRecovery = {};
    await w.fullCi.refresh();
    expect([w.issues.length, w.issues[0]!.comments.length, w.issues[1]!.comments.length]).toEqual([2, 1, 0]);
  });

  it('files again after a fix, except for a run that started before the fix was merged', async () => {
    const w = setup([run(52)], { 52: fail(A), 53: fail(A), 54: fail(A) });
    await w.fullCi.refresh();
    Object.assign(w.issues[0]!, { state: 'CLOSED', closedAt: '2026-12-24T03:30:00Z' });
    w.runs.unshift(run(53));
    await w.fullCi.refresh();
    expect([w.issues.length, w.issues[0]!.comments.length]).toEqual([1, 0]);
    w.runs.unshift(run(54));
    await w.fullCi.refresh();
    expect(w.issues.map(({ title }) => title)).toEqual([`agent-runner full CI run 52: ${A}`, `agent-runner full CI run 54: ${A}`]);
    expect(w.issues[1]!.body).toContain('最後に成功した全件: 直近 3 件の全件の実行にない');
  });

  it('adopts a worker-filed issue naming the run and ignores issues from strangers', async () => {
    const w = setup([run(52)], { 52: fail(A) });
    w.issues.push(filedBy('collaborator', 7, '定期 run 52 で a.servers.test.ts が落ちる'));
    await w.fullCi.refresh();
    expect(w.issues).toHaveLength(1);
    expect(w.issues[0]!.comments[0]!.body).toContain(A);
    expect(w.calls).toContainEqual(['issue', 'edit', '7', '--add-label', 'priority:high', '--add-label', 'status:ready', '--milestone', '段階1']);
    // The adopted issue also covers the next run through the comment.
    w.runs.unshift(run(53));
    w.logs[53] = fail(A);
    w.issues.push(filedBy('stranger', 8, 'agent-runner full CI run 1', { body: w.issues[0]!.comments[0]!.body }));
    w.issues[0]!.title = 'agent-runner full CI run 52';
    await w.fullCi.refresh();
    expect(w.issues.map(({ comments }) => comments.length)).toEqual([2, 0]);
  });

  it('names the job when its log has no failed test, and only logs lookup errors', async () => {
    const w = setup([run(52)], {});
    await w.fullCi.refresh();
    expect(w.issues[0]!.title).toBe('agent-runner full CI run 52: ジョブ servers / mixed-1');
    w.offline = true;
    await expect(w.fullCi.refresh()).resolves.toBeUndefined();
    expect(w.messages.at(-1)).toContain('自動マージは続けます');
  });
});

describe('failures that a worker filed from a PR first (#1493)', () => {
  const edits = (w: ReturnType<typeof setup>) => w.calls.filter(call => call[1] === 'edit');

  it.each([
    ['the test', mark(A)],
    ['the test with a copied retry note', mark(`${A} (initial run, 1st retry)`)],
    ['its file', mark('poc/a/a.servers.test.ts')],
  ])('uses an open issue that marks %s and files only the rest', async (_, body) => {
    const w = setup([run(52)], { 52: fail(A, B), 53: fail(A) });
    w.issues.push(filedBy('collaborator', 7, 'a が main で落ちる', { body: `本文\n\n${body}\n` }));
    await w.fullCi.refresh();
    expect(edits(w)).toEqual([['issue', 'edit', '7', '--add-label', 'priority:high', '--add-label', 'status:ready', '--milestone', '段階1']]);
    expect(w.issues.map(({ title }) => title)).toEqual(['a が main で落ちる', `agent-runner full CI run 52: ${B}`]);
    expect(w.issues[0]!.comments).toHaveLength(1);
    expect(w.issues[0]!.comments[0]!.body).toContain('/actions/runs/52');
    expect(w.issues[0]!.comments[0]!.body).not.toContain(B);
    // Later runs only add a comment: PM may have changed the labels since.
    w.runs.unshift(run(53));
    await w.fullCi.refresh();
    expect([w.issues.length, w.issues[0]!.comments.length, edits(w).length]).toEqual([2, 2, 1]);
  });

  it('reads marks in collaborator comments but not those of other people', async () => {
    const w = setup([run(52)], { 52: fail(A, B) });
    const comment = (login: string, body: string) => ({ body, author: { login }, viewerDidAuthor: false });
    w.issues.push(filedBy('collaborator', 7, 'a', { comments: [comment('collaborator', mark(A))] }),
      filedBy('collaborator', 8, 'b', { comments: [comment('stranger', mark(B))] }), filedBy('stranger', 9, 'b', { body: mark(B) }));
    await w.fullCi.refresh();
    expect(w.issues.map(({ title }) => title)).toEqual(['a', 'b', 'b', `agent-runner full CI run 52: ${B}`]);
    expect(w.issues.map(({ comments }) => comments.length)).toEqual([2, 1, 0, 0]);
    expect(edits(w).map(call => call[2])).toEqual(['7']);
  });

  it('files an issue when the marks name another test or are only quoted in a sentence', async () => {
    const w = setup([run(52)], { 52: fail(A) });
    w.issues.push(filedBy('collaborator', 7, 'x', { body: `${mark(B)}\n${mark(`${A} too`)}\n例: \`${mark(A)}\`` }));
    await w.fullCi.refresh();
    expect(w.issues).toHaveLength(2);
    expect(edits(w)).toEqual([]);
  });

  it.each<[string, Partial<Item>]>([
    ['has a state', { labels: ['status:in-review'] }],
    ['waits for the owner', { labels: ['needs-approval'] }],
    ['is claimed', { comments: [{ body: 'claim: someone', author: { login: 'collaborator' }, viewerDidAuthor: false }] }],
  ])('raises the priority but keeps the state of an issue that %s', async (_, rest) => {
    const w = setup([run(52)], { 52: fail(A) });
    w.issues.push(filedBy('collaborator', 7, 'a', { body: mark(A), milestone: { title: '横断' }, ...rest }));
    await w.fullCi.refresh();
    expect(w.issues).toHaveLength(1);
    expect(edits(w)).toEqual([['issue', 'edit', '7', '--add-label', 'priority:high']]);
  });

  it('prefers the recovery issue that already tracks the test', async () => {
    const w = setup([run(52)], { 52: fail(A), 53: fail(A) });
    await w.fullCi.refresh();
    w.issues.push(filedBy('collaborator', 7, 'a', { body: mark(A) }));
    w.runs.unshift(run(53));
    await w.fullCi.refresh();
    expect(w.issues.map(({ comments }) => comments.length)).toEqual([1, 0]);
    expect(edits(w)).toEqual([]);
  });

  it('tells open issues about the same test once when the recovery issue closes, without closing them', async () => {
    const w = setup([run(52)], { 52: fail(A, B) });
    await w.fullCi.refresh();
    w.issues.push(filedBy('collaborator', 7, 'a', { body: mark(A) }), filedBy('collaborator', 8, 'b', { body: mark('packages/bridge/src/b.servers.test.ts') }),
      filedBy('collaborator', 9, 'other', { body: mark('poc/c/c.servers.test.ts > works') }), filedBy('stranger', 10, 'a', { body: mark(A) }),
      filedBy('collaborator', 11, 'closed', { body: mark(A), state: 'CLOSED', closedAt: '2026-12-24T01:00:00Z' }),
      filedBy('collaborator', 12, 'a again', { body: mark(A), createdAt: '2026-12-24T06:00:00Z' }));
    await w.fullCi.refresh();
    expect(w.issues.every(({ comments }) => !comments.length)).toBe(true); // Still open.
    Object.assign(w.issues[0]!, { state: 'CLOSED', closedAt: '2026-12-24T05:00:00Z' });
    await w.fullCi.refresh();
    await w.fullCi.refresh();
    w.state.fullClosed = []; // Lost after the comments were written.
    await w.fullCi.refresh();
    expect(w.issues.map(({ number, comments }) => [number, comments.length])).toEqual([[100, 0], [7, 1], [8, 1], [9, 0], [10, 0], [11, 0], [12, 0]]);
    expect(w.issues[1]!.comments[0]!.body).toContain('同じテストの復旧 Issue #100 が閉じました');
    expect(w.issues[1]!.state).toBe('OPEN');
    expect(w.state.fullClosed).toEqual([100]);
  });
});

describe('full runs that cron does not start (#1445)', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const green = (databaseId: number, ms: number, rest: Partial<Run> = {}) => run(databaseId, { attempt: 1, conclusion: 'success', headSha: good, createdAt: ago(ms), ...rest });
  const dispatch = ['workflow', 'run', 'ci.yml', '--ref', 'main', '-f', 'periodic=true'];
  const starts = (w: ReturnType<typeof setup>) => w.calls.filter(call => call[0] === 'workflow');
  beforeEach(() => { vi.setSystemTime(now); });

  it('starts one when the last began 3 hours ago and the base has changed, at most once per 3 hours', async () => {
    const w = setup([green(50, fullIntervalMs)], {});
    await w.fullCi.refresh();
    expect(starts(w)).toEqual([dispatch]);
    expect(w.calls).toContainEqual(['git', 'diff', '--no-renames', '--name-only', '-z', good, 'origin/main']);
    expect(w.state.fullStart).toEqual({ at: now });
    // The new run may never appear in the list.
    vi.setSystemTime(now + fullIntervalMs - 1);
    await w.fullCi.refresh();
    expect(starts(w)).toHaveLength(1);
    vi.setSystemTime(now + fullIntervalMs);
    await w.fullCi.refresh();
    expect(starts(w)).toHaveLength(2);
  });

  it('starts one when there is no full run yet', async () => {
    const w = setup([], {});
    await w.fullCi.refresh();
    expect(starts(w)).toEqual([dispatch]);
  });

  it.each([
    ['only Markdown changed', [green(50, 9 * 3600_000)], ['docs/workflow.md', 'README.md']],
    ['nothing changed', [green(50, 9 * 3600_000)], []],
    ['the last run began under 3 hours ago', [green(50, fullIntervalMs - 1)], ['tools/a.ts']],
    ['a dispatched run began under 3 hours ago', [green(51, 3600_000, { event: 'workflow_dispatch' }), green(50, 9 * 3600_000)], ['tools/a.ts']],
    ['a run is in progress', [green(50, 9 * 3600_000, { status: 'in_progress', conclusion: null })], ['tools/a.ts']],
    ['a run is queued', [green(51, 9 * 3600_000, { event: 'workflow_dispatch', status: 'queued', conclusion: null }), green(50, 10 * 3600_000)], ['tools/a.ts']],
    ['the day already has the planned runs', Array.from({ length: fullRunsPerDay }, (_, i) => green(60 - i, fullIntervalMs + i * 3600_000)), ['tools/a.ts']],
  ])('does not start one when %s', async (_, runs, changed) => {
    const w = setup(runs, {});
    w.changed = changed;
    await w.fullCi.refresh();
    expect(starts(w)).toEqual([]);
    expect(w.state.fullStart).toBeUndefined();
    expect(w.messages).toEqual([]);
  });

  it('does not count a cancelled run as started', async () => {
    const w = setup([green(51, 3600_000, { conclusion: 'cancelled' }), green(50, 9 * 3600_000)], {});
    await w.fullCi.refresh();
    expect(starts(w)).toEqual([dispatch]);
  });

  it('reruns a red dispatched run before starting another, then files it like a scheduled one', async () => {
    const red = { event: 'workflow_dispatch', headSha: bad, conclusion: 'failure' };
    const w = setup([green(52, 4 * 3600_000, red), green(50, 9 * 3600_000)], { 52: fail(A) });
    await w.fullCi.refresh();
    await w.fullCi.refresh(); // GitHub still reports the first attempt.
    expect(w.calls).toEqual([['run', 'rerun', '52', '--failed']]);
    w.runs[0] = green(52, 4 * 3600_000, { ...red, attempt: 2 });
    w.changed = [];
    await w.fullCi.refresh();
    expect(w.issues.map(({ title }) => title)).toEqual([`agent-runner full CI run 52: ${A}`]);
    expect(w.issues[0]!.labels).toEqual(['status:ready', 'priority:high', 'type:bug']);
    expect(w.issues[0]!.body).toContain(`compare/${good}...${bad}`);
    expect(w.state.fullRecovery?.[52]?.issues).toEqual([100]);
  });

  it('starts one when the requested rerun never begins', async () => {
    const w = setup([green(52, 4 * 3600_000, { headSha: bad, conclusion: 'failure' })], { 52: fail(A) });
    await w.fullCi.refresh();
    expect(starts(w)).toEqual([]);
    vi.setSystemTime(now + 3600_000);
    await w.fullCi.refresh();
    expect(starts(w)).toEqual([dispatch]);
  });
});
