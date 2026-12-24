import { describe, expect, it } from 'vitest';
import { runnerNotAcquired, activeClaims, baseMergeDecision, inertBaseChange, latestBaseRun, mainlineConclusion, recoveryIssueFor, canMerge, checksFailed, dependencies, failedChecks, isDependencyBlocked, isWorkerDependencyBlocked, ownerDependenciesMarker, waitsForManualRun } from './policy.ts';
import { actionsJob, latestChecks } from './checks.ts';
import type { Issue, PullRequest } from './policy.ts';

const issue: Issue = { number: 7, title: 'test', body: '', state: 'OPEN', labels: [], comments: [] };
const runs = [{ headSha: 'abc', event: 'pull_request', status: 'completed', conclusion: 'success' }];
const passing = (): PullRequest => ({
  number: 9, state: 'OPEN', isDraft: false, baseRefName: 'main', headRefName: '7-test', headRefOid: 'abc',
  mergeStateStatus: 'CLEAN', reviewDecision: '', labels: [], closingIssuesReferences: [{ number: 7 }],
  statusCheckRollup: ['check', 'servers / result'].map(name => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' })),
});

describe('runner policy', () => {
  it('recognizes a job GitHub never gave a runner only without steps and with its annotation (#1245)', () => {
    // Shape observed on run 51096956103 attempt 1 (convert / macos-latest).
    const note = [{ annotation_level: 'failure', message: 'The job was not acquired by Runner of type hosted even after multiple attempts' },
      { annotation_level: 'notice', message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.' }];
    const job = { run_id: 51096956103, run_attempt: 1, conclusion: 'cancelled', steps: [] };
    expect(runnerNotAcquired(job, note)).toBe(true);
    expect(runnerNotAcquired({ ...job, steps: [{ name: 'Set up job' }] }, note)).toBe(false);
    expect(runnerNotAcquired(job, note.slice(1))).toBe(false);
    expect(runnerNotAcquired({ ...job, conclusion: 'success' }, note)).toBe(false);
  });
  it('reads the Actions job only for checks of the configured repository', () => {
    const url = (repo: string) => ({ detailsUrl: `https://github.com/${repo}/actions/runs/51096956103/job/157781559390` });
    expect(actionsJob(url('tapu18/silkport'), 'tapu18/silkport')).toBe('157781559390');
    expect(actionsJob(url('other/repo'), 'tapu18/silkport')).toBeUndefined();
    expect(actionsJob({ detailsUrl: 'https://example.com/ci' }, 'tapu18/silkport')).toBeUndefined();
  });
  it('reads explicit dependencies without treating background links as blockers', () => {
    expect(dependencies('### 背景\nSee #99\n### 依存\n- #1\n- #2\n### メモ\nSee #98\nDepends on: #3, #1')).toEqual([1, 2, 3]);
  });
  it.each([
    [235, 'Depends on: #234, #230\n\nDepends on: #303（#200 から付け替え。#200 → #102 → #235 の循環を解くため）', [234, 230, 303]],
    [98, 'Depends on: #95, #96, #169\n\nDepends on: #134（#98 の作業に足した修飾句の正解データ）\n\nDepends on: #123（#96 のシナリオを補う）', [95, 96, 169, 134, 123]],
    [19, '## 依存\nDepends on: #169, #98, #102\n\n依存の変更：#98 と #102 を足した。#102 の #19 への依存は外した。', [169, 98, 102]],
  ])('ignores explanatory references in the dependency declarations from #%i', (_number, body, expected) => {
    expect(dependencies(body)).toEqual(expected);
  });
  it('reads Japanese fields and legacy section lists with inline annotations', () => {
    expect(dependencies([
      '依存：#166',
      '## Dependencies',
      '#12（抽出）、#13（パーサ。参考（#99））、#14（ID 対応）、型のカタログ #46',
      '- #15 (see #100), #16',
      '- 経緯は #101 を参照',
      '### Notes',
      '- #102',
    ].join('\r\n'))).toEqual([166, 12, 13, 14, 15, 16]);
  });
  it('requires the dependency numbers to start the field or section entry', () => {
    expect(dependencies('Depends on: なし（#99 は完了）\n## 依存\nなし（#98 は完了）')).toEqual([]);
  });
  it('tracks chronological claims and explicit cancellations', () => {
    expect(activeClaims([{ body: 'claim: first (branch a)' }, { body: 'claim: second (branch b)' },
      { body: 'claim-cancelled: first\nStopped' }])).toEqual(['second']);
  });
  it('requires a successful CI workflow for the current head, regardless of job names', () => {
    const pr = passing();
    expect(canMerge(issue, pr, 'main', runs)).toBe(true);
    expect(canMerge(issue, pr, 'main', [])).toBe(false);
    expect(canMerge(issue, pr, 'main', [{ ...runs[0]!, headSha: 'old' }])).toBe(false);
    expect(canMerge(issue, pr, 'main', [{ ...runs[0]!, event: 'push' }])).toBe(false);
    expect(canMerge(issue, pr, 'main', [{ ...runs[0]!, status: 'in_progress', conclusion: null }, ...runs])).toBe(false);
    expect(canMerge(issue, pr, 'main', [{ ...runs[0]!, conclusion: 'failure' }, ...runs])).toBe(false);
    pr.statusCheckRollup = [];
    expect(canMerge(issue, pr, 'main', runs)).toBe(false);
  });
  it('rejects pending, failed and unordered duplicate checks', () => {
    for (const check of [
      { name: 'check', status: 'IN_PROGRESS', conclusion: '' },
      { name: 'extra', status: 'COMPLETED', conclusion: 'FAILURE' },
      { context: 'external', state: 'PENDING' },
    ]) {
      const pr = passing();
      pr.statusCheckRollup.push(check);
      expect(canMerge(issue, pr, 'main', runs)).toBe(false);
    }
  });
  it.each([false, true])('uses newer success over old cancellation regardless of order: %s', reverse => {
    const pr = passing();
    const old = { ...pr.statusCheckRollup[0]!, workflowName: 'CI', startedAt: '2026-12-04T01:00:00Z', conclusion: 'CANCELLED' };
    const current = { ...old, startedAt: '2026-12-04T02:00:00Z', conclusion: 'SUCCESS' };
    pr.statusCheckRollup = reverse ? [current, old] : [old, current];
    expect(canMerge(issue, pr, 'main', runs)).toBe(true);
    expect(failedChecks(pr)).toEqual([]);
    expect(latestChecks(pr.statusCheckRollup)).toEqual([current]);
  });
  it.each(['CANCELLED', 'FAILURE', 'IN_PROGRESS'])('rejects newer %s over old success', result => {
    const pr = passing();
    const old = { ...pr.statusCheckRollup[0]!, startedAt: '2026-12-04T01:00:00Z' };
    const current = { ...old, startedAt: '2026-12-04T02:00:00Z', status: result === 'IN_PROGRESS' ? result : 'COMPLETED', conclusion: result === 'IN_PROGRESS' ? '' : result };
    for (const checks of [[old, current], [current, old]]) {
      pr.statusCheckRollup = checks;
      expect(canMerge(issue, pr, 'main', runs)).toBe(false);
      expect(failedChecks(pr)).toEqual(result === 'IN_PROGRESS' ? [] : ['check']);
    }
  });
  it.each(['CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'FAILURE', 'ERROR', 'cancelled'])('detects failed conclusion %s', conclusion => {
    expect(failedChecks({ ...passing(), statusCheckRollup: [{ name: 'job', conclusion }] })).toEqual(['job']);
  });
  it('keeps workflows and legacy status contexts separate', () => {
    const checks = [
      { name: 'check', workflowName: 'CI', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { name: 'check', workflowName: 'other', status: 'COMPLETED', conclusion: 'FAILURE' },
      { context: 'check', state: 'FAILURE', createdAt: '2026-12-04T01:00:00Z' },
      { context: 'check', state: 'SUCCESS', createdAt: '2026-12-04T02:00:00Z' },
    ];
    expect(latestChecks(checks)).toEqual([checks[0], checks[1], checks[3]]);
  });
  it('orders queued jobs by job ID even before they have a start time', () => {
    const old = { name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-04T01:00:00Z', detailsUrl: 'https://github.com/owner/repo/actions/runs/10/job/100' };
    const queued = { ...old, status: 'QUEUED', conclusion: '', startedAt: '0001-01-01T00:00:00Z', detailsUrl: 'https://github.com/owner/repo/actions/runs/11/job/101' };
    expect(latestChecks([queued, old])).toEqual([queued]);
    expect(canMerge(issue, { ...passing(), statusCheckRollup: [queued, old] }, 'main', runs)).toBe(false);
  });
  it('retains ambiguous duplicate results when timestamps are missing or equal', () => {
    for (const dates of [{}, { startedAt: '2026-12-04T01:00:00Z' }]) {
      const checks = [{ name: 'check', conclusion: 'SUCCESS', ...dates }, { name: 'check', conclusion: 'CANCELLED', ...dates }];
      expect(latestChecks(checks)).toEqual(checks);
      expect(failedChecks({ ...passing(), statusCheckRollup: checks })).toEqual(['check']);
    }
  });
  it('uses a consistent timestamp ordering when providers are mixed', () => {
    const old = { name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-04T01:00:00Z', detailsUrl: 'https://github.com/owner/repo/actions/runs/10/job/101' };
    const current = { ...old, conclusion: 'CANCELLED', startedAt: '2026-12-04T03:00:00Z', detailsUrl: 'https://github.com/owner/repo/actions/runs/11/job/100' };
    const external = { ...old, startedAt: '2026-12-04T02:00:00Z', detailsUrl: 'https://external.example/check' };
    expect(latestChecks([old, current, external])).toEqual([current]);
    expect(canMerge(issue, { ...passing(), statusCheckRollup: [old, current, external] }, 'main', runs)).toBe(false);
  });
  it('preserves undated failures alongside dated reruns in every order', () => {
    const unknown = { name: 'check', conclusion: 'CANCELLED' };
    const old = { name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-04T01:00:00Z' };
    const current = { ...old, startedAt: '2026-12-04T02:00:00Z' };
    for (const checks of [[old, unknown, current], [unknown, current, old], [current, old, unknown]]) {
      expect(latestChecks(checks)).toHaveLength(2);
      expect(failedChecks({ ...passing(), statusCheckRollup: checks })).toEqual(['check']);
    }
  });
  it('accepts an aggregate result with no selected jobs or a successful subset', () => {
    expect(canMerge(issue, passing(), 'main', runs)).toBe(true);
    const pr = passing();
    pr.statusCheckRollup.push({ name: 'servers / scenarios-1', status: 'COMPLETED', conclusion: 'SUCCESS' });
    expect(canMerge(issue, pr, 'main', runs)).toBe(true);
    pr.statusCheckRollup[1]!.conclusion = 'FAILURE';
    expect(canMerge(issue, pr, 'main', runs)).toBe(false);
  });
  it('never merges approval waits, drafts, unlinked PRs, conflicting PRs or stacked PRs', () => {
    expect(canMerge({ ...issue, labels: [{ name: 'needs-approval' }] }, passing(), 'main', runs)).toBe(false);
    for (const override of [
      { labels: [{ name: 'needs-approval' }] }, { isDraft: true }, { closingIssuesReferences: [] },
      { baseRefName: 'other' }, { mergeStateStatus: 'DIRTY' }, { reviewDecision: 'CHANGES_REQUESTED' },
    ]) expect(canMerge(issue, { ...passing(), ...override }, 'main', runs)).toBe(false);
  });
  it('distinguishes failed CI from absent or pending CI', () => {
    expect(checksFailed({ ...passing(), statusCheckRollup: [] })).toBe(false);
    expect(checksFailed({ ...passing(), statusCheckRollup: [{ conclusion: 'FAILURE' }] })).toBe(true);
  });
});

it('waits for unfinished manual runs only on the head of a draft that needs no worker now (#1394)', () => {
  const draft = { ...passing(), isDraft: true };
  const manual = { headSha: 'abc', event: 'workflow_dispatch', status: 'queued', conclusion: null };
  expect(waitsForManualRun(draft, [manual])).toBe(true);
  expect(waitsForManualRun(draft, [{ ...manual, status: 'completed', conclusion: 'failure' }])).toBe(false);
  expect(waitsForManualRun(draft, [{ ...manual, headSha: 'old' }])).toBe(false);
  expect(waitsForManualRun(passing(), [manual])).toBe(false);
  expect(waitsForManualRun({ ...draft, mergeStateStatus: 'DIRTY' }, [manual])).toBe(false);
  expect(waitsForManualRun({ ...draft, reviewDecision: 'CHANGES_REQUESTED' }, [manual])).toBe(false);
});

describe('dependency waits (#820)', () => {
  const item = (body: string, ...labels: string[]) => ({ body, labels: labels.map(name => ({ name })) });
  it('lets a claimed worker resume with status:in-progress left beside status:blocked', () => {
    expect(isWorkerDependencyBlocked(item('Depends on: #8', 'status:blocked'))).toBe(true);
    expect(isWorkerDependencyBlocked(item('Depends on: #8', 'status:in-progress', 'status:blocked', 'type:infra'))).toBe(true);
    // Unclaimed issues keep the strict rule.
    expect(isDependencyBlocked(item('Depends on: #8', 'status:in-progress', 'status:blocked'))).toBe(false);
  });
  it('does not resume with a Blocked line, needs-approval, or another status label', () => {
    expect(isWorkerDependencyBlocked(item('Depends on: #8\nBlocked: 待つ', 'status:in-progress', 'status:blocked'))).toBe(false);
    expect(isWorkerDependencyBlocked(item('Depends on: #8', 'status:in-progress', 'status:blocked', 'needs-approval'))).toBe(false);
    for (const status of ['status:paused', 'status:in-review', 'status:ready'])
      expect(isWorkerDependencyBlocked(item('Depends on: #8', 'status:in-progress', 'status:blocked', status))).toBe(false);
    expect(isWorkerDependencyBlocked(item('Depends on: #8', 'status:in-progress'))).toBe(false);
  });
  it('keys owner notices by the sorted dependency set', () => {
    expect(ownerDependenciesMarker([806, 793, 806])).toBe('<!-- agent-runner-owner-dependencies-closed:793,806 -->');
    expect(ownerDependenciesMarker([420, 601])).not.toBe(ownerDependenciesMarker([420, 601, 793, 806]));
  });
});

const merges = (...args: Parameters<typeof baseMergeDecision>) => baseMergeDecision(...args) === 'merge';

describe('base merge safety', () => {
  const success = { headSha: 'base', event: 'push', status: 'completed', conclusion: 'success' };
  const cancelled = { ...success, headSha: 'cancelled', conclusion: 'cancelled' };
  const pending = { ...success, headSha: 'pending', status: 'in_progress', conclusion: null };

  it('blocks a failed latest completed push while a newer push is pending', () => {
    expect(merges([pending, { ...success, conclusion: 'failure' }, success], [], [])).toBe(false);
    expect(merges([], [], [])).toBe(false);
    expect(merges([success], [], [])).toBe(true);
  });
  it('blocks when the latest push was cancelled even with an older success', () => {
    expect(merges([cancelled, success], [], [])).toBe(false);
  });
  it('judges the base by its push CI only: a red scheduled full run does not block, a red push does (#1343)', () => {
    const full = { ...success, event: 'schedule' };
    expect(merges([{ ...full, conclusion: 'failure' }, success], [], [])).toBe(true);
    expect(merges([full, { ...success, conclusion: 'failure' }], [], [])).toBe(false);
    expect(merges([{ ...success, event: 'workflow_dispatch', conclusion: 'failure' }, success], [], [])).toBe(true);
  });
  it('judges a nightly run by its mainline jobs, not quarantine-* (#1086)', () => {
    const ok = (name: string) => ({ name, conclusion: 'success' });
    const bad = (name: string, conclusion = 'failure') => ({ name, conclusion });
    expect(mainlineConclusion([ok('check (型チェックとNodeのテスト)'), bad('servers / quarantine-mixed-1'), ok('servers / result')])).toBe('success');
    expect(mainlineConclusion([ok('check (型チェックとNodeのテスト)'), bad('servers / scenarios-6'), bad('servers / result')])).toBe('failure');
    expect(mainlineConclusion([bad('check (型チェックとNodeのテスト)')])).toBe('failure');
    expect(mainlineConclusion([bad('servers / result', 'cancelled'), bad('quarantine-bridge-1')])).toBe('failure');
    expect(mainlineConclusion([ok('check'), { name: 'servers / performance', conclusion: 'skipped' }])).toBe('success');
  });
  it('skips a cancelled push when a newer push is pending and uses the previous completed result', () => {
    expect(merges([pending, cancelled, success], [], [])).toBe(true);
    expect(merges([pending, cancelled], [], [])).toBe(false);
  });
  it('blocks overlapping changes until the branch includes the base', () => {
    expect(merges([success], ['shared'], ['shared'])).toBe(false);
    expect(merges([success], [], ['shared'])).toBe(true);
    expect(baseMergeDecision([success], ['docs/a.md'], ['docs/a.md'])).toBe('update');
  });
  it('updates a PR when the base changed code, tests or settings in other files (#788 after #791)', () => {
    const prChanges = ['packages/converter/src/datapacks.test.ts', 'packages/bridge/src/runtime-score-ir.data.test.ts'];
    for (const path of ['packages/converter/src/display.ts', 'tools/agent-runner.ts', '.github/workflows/ci.yml',
      'scenarios/scores/a.json', 'package.json', 'package-lock.json', 'docs/compatibility.jsonl', 'poc/launcher/pack/manifest.json']) {
      expect(baseMergeDecision([success], ['docs/a.md', path], prChanges)).toBe('update');
    }
  });
  it('merges without an update when the base changed only Markdown documents, so updates cannot loop', () => {
    expect(baseMergeDecision([success], ['docs/a.md', 'docs/findings/b/c.md', 'README.md', 'CLAUDE.md'], ['packages/x.ts'])).toBe('merge');
    expect(baseMergeDecision([success], [], ['packages/x.ts'])).toBe('merge');
    expect(inertBaseChange('packages/core/README.md')).toBe(false);
  });
  it('waits instead of updating while the base CI does not allow merges', () => {
    expect(baseMergeDecision([{ ...success, conclusion: 'failure' }], ['packages/x.ts'], [])).toBe('wait');
    expect(baseMergeDecision([{ ...success, conclusion: 'failure', attempt: 2, databaseId: 9 }], ['packages/x.ts'], [], 9)).toBe('update');
  });
});

describe('base recovery issue', () => {
  it('reuses the oldest open issue naming the run ID in its title', () => {
    expect(recoveryIssueFor([
      { number: 799, title: 'agent-runner base CI run 47933014303' },
      { number: 797, title: 'main の check が失敗する（run 47933014303）' },
      { number: 800, title: 'run 479330143030 の別件' },
    ], 47933014303)).toBe(797);
    expect(recoveryIssueFor([{ number: 1, title: 'run 147933014303' }], 47933014303)).toBeUndefined();
  });
});
