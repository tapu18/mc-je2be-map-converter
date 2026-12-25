import { describe, expect, it } from 'vitest';
import { analyzeBlockers, formatReport, unattendedDependencies } from './milestone-blockers-graph.ts';
import type { GraphIssue } from './milestone-blockers-graph.ts';

const issue = (number: number, labels: string[], deps: number[] = [], milestone?: string): GraphIssue => ({
  number,
  title: `Issue ${number}`,
  body: deps.length ? `本文\n\nDepends on: ${deps.map(d => `#${d}`).join(', ')}` : '本文',
  labels: labels.map(name => ({ name })),
  milestone: milestone ? { title: milestone } : null,
});

describe('milestone blockers', () => {
  it('follows a deep chain and reports its depth and leaf', () => {
    const report = analyzeBlockers([
      issue(1, ['status:blocked'], [2]),
      issue(2, ['status:blocked'], [3]),
      issue(3, ['status:blocked'], [4]),
      issue(4, ['status:ready', 'model:light'], [], '段階1'),
    ], [], [1]);
    expect(report.targets).toEqual([{ number: 1, title: 'Issue 1', missing: false, openDependencies: 3, maxDepth: 3 }]);
    expect(report.leaves.map(r => [r.issue.number, r.downstream])).toEqual([[4, 3]]);
    const text = formatReport(report);
    expect(text).toContain('| #4 | 3 |  | model:light | 段階1 | #1 | Issue 4 |');
  });

  it('counts merged branches once and orders leaves by downstream, then priority:high', () => {
    const report = analyzeBlockers([
      issue(10, [], [11, 12]),
      issue(11, ['status:blocked'], [13]),
      issue(12, ['status:blocked'], [13, 14]),
      issue(13, ['status:ready']),
      issue(14, ['status:ready']),
      issue(15, ['status:ready', 'priority:high']),
      issue(20, [], [15, 16]),
      issue(16, ['status:ready']),
    ], [], [10, 20]);
    expect(report.targets.map(t => [t.number, t.openDependencies, t.maxDepth])).toEqual([[10, 4, 2], [20, 2, 1]]);
    // #13 は #11・#12 の合流点。下流は #11 #12 #10 の3件
    expect(report.leaves.map(r => [r.issue.number, r.downstream])).toEqual([[13, 3], [14, 2], [15, 1], [16, 1]]);
    expect(report.leaves.find(r => r.issue.number === 13)!.targets).toEqual([10]);
    expect(formatReport(report)).toContain('| #15 | 1 | ✓ |');
  });

  it('excludes closed dependencies and warns about unknown ones', () => {
    const report = analyzeBlockers([
      issue(1, ['status:ready'], [2, 3]),
      issue(4, ['status:ready'], [99]),
    ], [2], [1]);
    // #2 は閉じているので待たない。#3 は存在しない
    expect(report.targets[0]!.openDependencies).toBe(0);
    expect(report.leaves.map(r => r.issue.number)).toEqual([1]);
    expect(report.unknownDependencies).toEqual([{ from: 1, to: 3 }]);
    expect(formatReport(report)).toContain('存在しない依存先: #1 → #3');
  });

  it('detects cycles without looping and never treats cycle members as leaves', () => {
    const report = analyzeBlockers([
      issue(1, [], [2]),
      issue(2, ['status:ready'], [3]),
      issue(3, ['status:ready'], [2, 4]),
      issue(4, ['status:ready']),
    ], [], [1]);
    expect(report.cycles).toEqual([[2, 3]]);
    expect(report.leaves.map(r => r.issue.number)).toEqual([4]);
    expect(formatReport(report)).toContain('循環依存: #2 → #3 → #2');
  });

  it('lists bottlenecks waiting on work in progress, review, approval or the owner', () => {
    const report = analyzeBlockers([
      issue(1, [], [2, 3, 4, 5]),
      issue(2, ['status:in-progress']),
      issue(3, ['status:in-review', 'priority:high']),
      issue(4, ['needs-approval']),
      issue(5, ['owner-task'], [4]),
      issue(6, ['status:in-progress']),
    ], [], [1, 7]);
    expect(report.bottlenecks.map(r => [r.issue.number, r.downstream, r.waitingOn])).toEqual([
      [4, 2, ['needs-approval']],
      [3, 1, ['status:in-review']],
      [2, 1, ['status:in-progress']],
      [5, 1, ['owner-task']],
    ]);
    expect(report.targets[1]).toMatchObject({ number: 7, missing: true });
    expect(formatReport(report)).toContain('目標 #7 は開いている Issue にない');
  });

  it('lists issues held only by a Blocked: line, with the reason, unless a dependency is open', () => {
    const held = (number: number, labels: string[], reason: string, deps: number[] = []): GraphIssue => {
      const base = issue(number, labels, deps);
      return { ...base, body: `${base.body}\n\nBlocked: ${reason}` };
    };
    const report = analyzeBlockers([
      issue(1, [], [2, 3, 4, 5, 6, 7]),
      held(2, ['status:blocked'], '上流の修正 A | B を待つ'),
      // 閉じた依存先の行が残っていても保留として出す
      held(3, ['status:blocked'], '観測待ち', [90]),
      // 開いている依存先があれば依存待ちのまま
      held(4, ['status:blocked'], '依存も待つ', [8]),
      // status:blocked がなければ Blocked: 行だけでは出さない
      held(5, ['status:ready'], '古い行'),
      // Blocked: 行がなければ出さない
      issue(6, ['status:blocked']),
      held(7, ['status:blocked', 'needs-approval'], ''),
      issue(8, ['status:ready']),
    ], [90], [1]);
    expect(report.bottlenecks.map(r => [r.issue.number, r.waitingOn])).toEqual([
      [2, ['Blocked: 上流の修正 A | B を待つ']],
      [3, ['Blocked: 観測待ち']],
      [7, ['needs-approval', 'Blocked: （理由の記載なし）']],
    ]);
    expect(report.leaves.map(r => r.issue.number)).toEqual([8, 5]);
    expect(formatReport(report)).toContain('| #2 | Blocked: 上流の修正 A \\| B を待つ | 1 |  | #1 | Issue 2 |');
  });

  it('warns about dependencies of claimed blocked issues that have neither a state label nor a claim', () => {
    const open = [
      issue(1, ['status:blocked'], [10, 11, 12, 13, 14, 90]),
      issue(2, ['status:blocked'], [10, 15]),
      issue(3, ['status:blocked'], [16]), // claim がない
      issue(4, ['status:in-progress'], [16]), // 待っていない
      issue(10, ['type:infra']),
      issue(11, ['status:ready']),
      issue(12, []), // claim がある
      issue(13, ['needs-approval']),
      issue(14, ['owner-task']),
      issue(15, []),
      issue(16, []),
    ];
    const unattended = unattendedDependencies(open, new Set([1, 2, 4, 12]));
    expect(unattended.map(u => [u.issue.number, u.waiting])).toEqual([[10, [1, 2]], [15, [2]]]);
    // 目標の依存ツリーの外でも出す
    const text = formatReport(analyzeBlockers(open, [90], [11]), unattended);
    expect(text).toContain('## 警告\n\n- 状態ラベルも claim もない依存先: #10（#1 #2 の worker が待っている。Issue 10）');
    expect(formatReport(analyzeBlockers(open, [90], [11]), [])).not.toContain('## 警告');
  });
});
