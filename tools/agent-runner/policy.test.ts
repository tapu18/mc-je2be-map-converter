import { describe, expect, it } from 'vitest';
import { activeClaims, baseAllowsMerge, canMerge, checksFailed, dependencies, failedChecks } from './policy.ts';
import { latestChecks } from './checks.ts';
import type { Issue, PullRequest } from './policy.ts';

const issue: Issue = { number: 7, title: 'test', body: '', state: 'OPEN', labels: [], comments: [] };
const runs = [{ headSha: 'abc', event: 'pull_request', status: 'completed', conclusion: 'success' }];
const passing = (): PullRequest => ({
  number: 9, state: 'OPEN', isDraft: false, baseRefName: 'main', headRefName: '7-test', headRefOid: 'abc',
  mergeStateStatus: 'CLEAN', reviewDecision: '', labels: [], closingIssuesReferences: [{ number: 7 }],
  statusCheckRollup: ['check', 'servers / result'].map(name => ({ name, status: 'COMPLETED', conclusion: 'SUCCESS' })),
});

describe('runner policy', () => {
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

describe('base merge safety', () => {
  const success = { headSha: 'base', event: 'push', status: 'completed', conclusion: 'success' };
  const cancelled = { ...success, headSha: 'cancelled', conclusion: 'cancelled' };
  const pending = { ...success, headSha: 'pending', status: 'in_progress', conclusion: null };

  it('blocks a failed latest completed push while a newer push is pending', () => {
    expect(baseAllowsMerge([pending, { ...success, conclusion: 'failure' }, success], [], [])).toBe(false);
    expect(baseAllowsMerge([], [], [])).toBe(false);
    expect(baseAllowsMerge([success], [], [])).toBe(true);
  });
  it('blocks when the latest push was cancelled even with an older success or newer nightly success', () => {
    expect(baseAllowsMerge([cancelled, success], [], [])).toBe(false);
    expect(baseAllowsMerge([{ ...success, event: 'schedule' }, cancelled, success], [], [])).toBe(false);
  });
  it('skips a cancelled push when a newer push is pending and uses the previous completed result', () => {
    expect(baseAllowsMerge([pending, cancelled, success], [], [])).toBe(true);
    expect(baseAllowsMerge([pending, cancelled], [], [])).toBe(false);
  });
  it('blocks overlapping changes until the branch includes the base', () => {
    expect(baseAllowsMerge([success], ['shared'], ['shared'])).toBe(false);
    expect(baseAllowsMerge([success], ['base'], ['pr'])).toBe(true);
    expect(baseAllowsMerge([success], [], ['shared'])).toBe(true);
  });
});
