import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createBaseCi } from './base-ci.ts';
import { validateConfig, workerFor } from './config.ts';
import type { GitHub } from './github.ts';
import { createLimits } from './limits.ts';
import type { Issue, WorkflowRun } from './policy.ts';
import { CommandError } from './process.ts';
import { openStore, readSavedState } from './state.ts';
import type { State, Task } from './state.ts';
import { createWorker } from './worker.ts';

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const directory = async () => {
  const path = await mkdtemp(join(tmpdir(), 'je2be-runner-modules-'));
  temporary.push(path);
  return path;
};
const emptyState = (): State => ({ version: 1, repo: 'owner/repo', day: '', runs: 0, tasks: [] });
const config = validateConfig({ repo: 'owner/repo', limitWaitSeconds: 60 });

it('validates the configuration and applies at most one worker override', () => {
  expect(() => validateConfig({ repo: 'owner/repo', unknown: 1 })).toThrow('Unknown config key: unknown');
  const overridden = validateConfig({ repo: 'owner/repo', milestone: 'M', workerOverrides: {
    a: { agent: 'claude', agentArgs: ['--permission-mode', 'auto'] }, b: { agent: 'codex' } } });
  expect(overridden.milestones).toEqual(['M']);
  const item = (...labels: string[]) => ({ number: 7, labels: labels.map(name => ({ name })) });
  expect(workerFor(overridden, item()).agent).toBe('codex');
  expect(workerFor(overridden, item('a'))).toMatchObject({ agent: 'claude', args: expect.arrayContaining(['--permission-mode', 'auto']) });
  expect(() => workerFor(overridden, item('a', 'b'))).toThrow('Multiple worker overrides match issue #7: a, b');
});

it('starts from an empty state, persists concurrent saves, and rejects another repository', async () => {
  const dir = await directory();
  expect(await readSavedState(dir)).toBeUndefined();
  const { state, save, statePath } = await openStore(dir, 'owner/repo');
  state.runs = 1;
  const first = save();
  state.runs = 2;
  await Promise.all([first, save()]);
  expect(JSON.parse(await readFile(statePath, 'utf8'))).toMatchObject({ version: 1, repo: 'owner/repo', runs: 2 });
  await expect(openStore(dir, 'owner/other')).rejects.toThrow('State version/repository mismatch');
});

it('holds only the CLI that failed, and ignores failures that are not a quota', async () => {
  const dir = await directory();
  const logfile = join(dir, 'worker.log');
  await writeFile(logfile, 'plain failure\n');
  const state = emptyState();
  let saves = 0;
  const limits = createLimits({ config, log: () => {} }, { state, save: async () => { saves++; } });
  expect(await limits.recordLimit('codex', logfile, new CommandError('failed', 1))).toBe(false);
  expect(saves).toBe(0);
  await limits.holdAfterFailure('codex', 'failed');
  expect(limits.limited('codex')).toMatchObject({ kind: 'failure', message: 'failed' });
  expect(limits.holdReason('codex')).toBe('起動失敗のため');
  expect(limits.limited('claude')).toBeUndefined();
  expect(saves).toBe(1);
});

it('reruns a red base once, then lets only the repair issue through until reset', async () => {
  const state = emptyState();
  const calls: string[][] = [];
  let run: WorkflowRun = { databaseId: 42, attempt: 1, headSha: 'base', event: 'push', status: 'completed', conclusion: 'failure' };
  let lookupFails = false;
  const github = {
    git: async () => 'base\n',
    gh: async (args: string[]) => { calls.push(args); return args[1] === 'create' ? 'https://github.com/owner/repo/issues/8\n' : ''; },
    json: async () => [],
    baseRuns: async () => { if (lookupFails) throw new Error('offline'); return [run]; },
  } as unknown as GitHub;
  const baseCi = createBaseCi({ config, log: () => {} }, github, { state, save: async () => {} });
  expect(baseCi.blocks(7)).toBe(false);
  await baseCi.refresh();
  await baseCi.refresh();
  expect(calls).toEqual([['run', 'rerun', '42', '--failed']]);
  expect(baseCi.blocks(7)).toBe(true);
  run = { ...run, attempt: 2 };
  await baseCi.refresh();
  expect(state.baseRecovery?.[42]?.issue).toBe(8);
  expect([baseCi.blocks(7), baseCi.blocks(8)]).toEqual([true, false]);
  baseCi.reset();
  expect(baseCi.blocks(7)).toBe(false);
  // An unknown base state must stop merges, including the repair's.
  lookupFails = true;
  await baseCi.refresh();
  expect([baseCi.blocks(7), baseCi.blocks(8)]).toEqual([true, true]);
});

it('validates maxParallel and defaults to one worker', () => {
  expect(config.maxParallel).toBe(1);
  expect(validateConfig({ repo: 'owner/repo', maxParallel: 2 }).maxParallel).toBe(2);
  for (const maxParallel of [0, -1, 1.5, '2', null]) expect(() => validateConfig({ repo: 'owner/repo', maxParallel })).toThrow('maxParallel must be a positive integer');
});

it('does not let a vaguer failure of a parallel worker shorten a known hold', async () => {
  const dir = await directory();
  const logfile = join(dir, 'worker.log');
  const reset = Math.floor(Date.now() / 1000) + 7200;
  await writeFile(logfile, JSON.stringify({ type: 'error', message: `You've hit your usage limit. |${reset}` }) + '\n');
  const limits = createLimits({ config, log: () => {} }, { state: emptyState(), save: async () => {} });
  expect(await limits.recordLimit('codex', logfile, new CommandError('failed', 1))).toBe(true);
  const until = limits.limited('codex')!.until;
  expect(until).toBeGreaterThan(Date.now() + 3600_000);
  await limits.holdAfterFailure('codex', 'failed');
  expect(limits.limited('codex')).toMatchObject({ until, kind: 'quota' });
});

it.each([[true, 0], [false, 4]])('refunds a launch only on the day it was counted (day changed: %s)', async (dayChanged, runs) => {
  const root = await directory();
  const worktree = join(root, 'tree');
  await mkdir(worktree);
  const go = join(root, 'go');
  await writeFile(join(root, 'git'), `#!/bin/sh\nprintf 'worktree ${worktree}\\nbranch refs/heads/b\\n'\n`, { mode: 0o755 });
  await writeFile(join(root, 'codex'), `#!/bin/sh\nwhile [ ! -e '${go}' ]; do sleep 0.02; done\necho '{"type":"error","message":"You have hit your usage limit."}' | sed "s/You have/You've/"\nexit 1\n`, { mode: 0o755 });
  vi.stubEnv('PATH', root + delimiter + process.env.PATH);
  try {
    const state: State = { ...emptyState(), day: '2026-01-01', runs: 4 };
    const store = { state, save: async () => {}, statePath: '' };
    const context = { config, root, stateDir: root, signal: new AbortController().signal, log: () => {} };
    const task: Task = { issue: 7, branch: 'b', worktree, claim: 'c', attempts: 0, phase: 'working' };
    const item: Issue = { number: 7, title: '', body: '', state: 'OPEN', labels: [], comments: [] };
    const github = { git: async () => 'base', comment: async () => '', status: async () => {} } as unknown as GitHub;
    const started = await createWorker(context, github, store, createLimits(context, store)).start(task, item);
    expect(state.runs).toBe(5);
    if (dayChanged) { state.day = '2026-01-02'; state.runs = 0; }
    await writeFile(go, '');
    await (started as { finished: Promise<void> }).finished;
    expect(state.runs).toBe(runs);
    expect(task).toMatchObject({ attempts: 0, totalAttempts: 0, launches: [{ counted: false, limited: true }] });
  } finally { vi.unstubAllEnvs(); }
});
