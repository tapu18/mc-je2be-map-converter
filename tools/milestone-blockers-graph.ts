// 締めの Issue から依存（Depends on: / 依存:）を逆引きし、開いている依存ツリーと着手可能な葉を求める。
// 読み取り専用の可視化（#612）。GitHub への書き込みは呼び出し側（tools/milestone-blockers.ts）もしない。
import { blockedReasons, dependencies, hasLabel } from './agent-runner/policy.ts';
import type { Issue } from './agent-runner/policy.ts';

export type GraphIssue = Pick<Issue, 'number' | 'title' | 'body' | 'labels'> & { milestone?: { title: string } | null };

export const bottleneckLabels = ['status:in-progress', 'status:in-review', 'needs-approval', 'owner-task'] as const;

export interface TargetSummary {
  number: number;
  title: string | undefined;
  // 開いている Issue として見つからなかった（閉じている、または存在しない）
  missing: boolean;
  openDependencies: number;
  maxDepth: number;
}

export interface Row {
  issue: GraphIssue;
  // 対象の依存ツリーの中で、この Issue を直接・間接に待っている開いている Issue の数
  downstream: number;
  targets: number[];
  // 待っている状態のラベルと、保留の理由（`Blocked: …`）
  waitingOn: string[];
}

export interface BlockerReport {
  targets: TargetSummary[];
  leaves: Row[];
  bottlenecks: Row[];
  cycles: number[][];
  unknownDependencies: { from: number; to: number }[];
}

// open: 開いている Issue。closed: 閉じている Issue（と PR）の番号。どちらにもない依存先を「存在しない」と警告する。
export function analyzeBlockers(open: GraphIssue[], closed: Iterable<number>, targets: number[]): BlockerReport {
  const byNumber = new Map(open.map(issue => [issue.number, issue]));
  const closedSet = new Set(closed);
  const edges = new Map<number, number[]>();
  const unknown: { from: number; to: number }[] = [];
  const edgesOf = (n: number): number[] => {
    let list = edges.get(n);
    if (list) return list;
    list = [];
    for (const dep of dependencies(byNumber.get(n)?.body ?? '')) {
      if (byNumber.has(dep)) list.push(dep);
      else if (!closedSet.has(dep)) unknown.push({ from: n, to: dep });
    }
    edges.set(n, list);
    return list;
  };

  // 対象ごとの到達集合。
  const reach = new Map<number, Set<number>>();
  for (const target of targets) {
    const seen = new Set<number>();
    const stack = byNumber.has(target) ? [...edgesOf(target)] : [];
    while (stack.length) {
      const n = stack.pop()!;
      if (seen.has(n)) continue;
      seen.add(n);
      stack.push(...edgesOf(n));
    }
    seen.delete(target);
    reach.set(target, seen);
  }
  const nodes = new Set<number>(targets.filter(t => byNumber.has(t)));
  for (const set of reach.values()) for (const n of set) nodes.add(n);

  // 循環の検出と最深段数（循環の戻り辺は数えない）。
  const cycles: number[][] = [];
  const cycleKeys = new Set<string>();
  const depth = new Map<number, number>();
  const onStack: number[] = [];
  const visit = (n: number): number => {
    const known = depth.get(n);
    if (known !== undefined) return known;
    onStack.push(n);
    let best = 0;
    for (const dep of edgesOf(n)) {
      const at = onStack.indexOf(dep);
      if (at >= 0) {
        const cycle = onStack.slice(at);
        const start = cycle.indexOf(Math.min(...cycle));
        const normalized = [...cycle.slice(start), ...cycle.slice(0, start)];
        const key = normalized.join(',');
        if (!cycleKeys.has(key)) {
          cycleKeys.add(key);
          cycles.push(normalized);
        }
        continue;
      }
      best = Math.max(best, 1 + visit(dep));
    }
    onStack.pop();
    depth.set(n, best);
    return best;
  };
  for (const n of [...nodes].sort((a, b) => a - b)) visit(n);

  // 逆辺（ツリー内に限る）で下流の数を数える。
  const reverse = new Map<number, number[]>();
  for (const n of nodes) for (const dep of edgesOf(n)) {
    if (!reverse.has(dep)) reverse.set(dep, []);
    reverse.get(dep)!.push(n);
  }
  const downstream = (n: number): number => {
    const seen = new Set<number>();
    const stack = [...(reverse.get(n) ?? [])];
    while (stack.length) {
      const m = stack.pop()!;
      if (seen.has(m) || m === n) continue;
      seen.add(m);
      stack.push(...(reverse.get(m) ?? []));
    }
    return seen.size;
  };

  // Blocked: 行だけで保留中の理由。開いている依存先があれば依存待ちとして扱い、出さない（#1255）。
  const holdReasons = (issue: GraphIssue): string[] =>
    hasLabel(issue, 'status:blocked') && edgesOf(issue.number).length === 0
      ? blockedReasons(issue.body).map(reason => `Blocked: ${reason || '（理由の記載なし）'}`)
      : [];

  const row = (n: number): Row => {
    const issue = byNumber.get(n)!;
    return {
      issue,
      downstream: downstream(n),
      targets: targets.filter(t => t === n || reach.get(t)!.has(n)),
      waitingOn: [...bottleneckLabels.filter(label => hasLabel(issue, label)), ...holdReasons(issue)],
    };
  };
  const order = (a: Row, b: Row): number =>
    b.downstream - a.downstream
    || Number(hasLabel(b.issue, 'priority:high')) - Number(hasLabel(a.issue, 'priority:high'))
    || a.issue.number - b.issue.number;

  const rows = [...nodes].map(row);
  return {
    targets: targets.map(t => ({
      number: t,
      title: byNumber.get(t)?.title,
      missing: !byNumber.has(t),
      openDependencies: reach.get(t)!.size,
      maxDepth: byNumber.has(t) ? depth.get(t)! : 0,
    })),
    leaves: rows.filter(r => hasLabel(r.issue, 'status:ready') && edgesOf(r.issue.number).length === 0).sort(order),
    bottlenecks: rows.filter(r => r.waitingOn.length > 0).sort(order),
    cycles,
    unknownDependencies: unknown.filter(u => nodes.has(u.from)).sort((a, b) => a.from - b.from || a.to - b.to),
  };
}

export interface Unattended {
  issue: GraphIssue;
  // この Issue を直接待っている status:blocked の Issue
  waiting: number[];
}

const statedLabels = ['needs-approval', 'owner-task', 'owner-inbox'];

// 有効な claim のある status:blocked の Issue が待つ依存先のうち、誰も着手しないまま残るもの（#1493）。
// 状態ラベルも claim もなければ、管理プログラムの着手候補に入らない。目標の依存ツリーの外も対象にする。
// 所有者を待つもの（ボトルネックの欄に出る）は除く。claimed: 有効な claim のある Issue の番号。
export function unattendedDependencies(open: GraphIssue[], claimed: ReadonlySet<number>): Unattended[] {
  const waiting = new Map<number, number[]>();
  for (const issue of open) {
    if (!hasLabel(issue, 'status:blocked') || !claimed.has(issue.number)) continue;
    for (const dep of dependencies(issue.body)) waiting.set(dep, [...(waiting.get(dep) ?? []), issue.number]);
  }
  return open
    .filter(issue => waiting.has(issue.number) && !claimed.has(issue.number)
      && !issue.labels.some(({ name }) => name.startsWith('status:') || statedLabels.includes(name)))
    .map(issue => ({ issue, waiting: waiting.get(issue.number)!.sort((a, b) => a - b) }))
    .sort((a, b) => b.waiting.length - a.waiting.length || a.issue.number - b.issue.number);
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function labelsWith(issue: GraphIssue, prefix: string): string {
  const names = issue.labels.map(l => l.name).filter(name => name.startsWith(prefix));
  return names.length ? names.join(' ') : '—';
}

function refs(numbers: number[]): string {
  return numbers.map(n => `#${n}`).join(' ');
}

export function formatReport(report: BlockerReport, unattended: Unattended[] = []): string {
  const out: string[] = ['# 締めの Issue の未完了依存', ''];
  out.push('| 目標 | タイトル | 開いている依存 | 最深段数 |', '| --- | --- | --- | --- |');
  for (const t of report.targets) {
    out.push(`| #${t.number} | ${t.missing ? '（開いていない／見つからない）' : cell(t.title ?? '')} | ${t.openDependencies} | ${t.maxDepth} |`);
  }

  out.push('', '## 着手可能な葉（status:ready、未完了の依存なし）', '');
  if (report.leaves.length === 0) out.push('なし');
  else {
    out.push('| Issue | 下流 | priority:high | model | マイルストーン | 目標 | タイトル |', '| --- | --- | --- | --- | --- | --- | --- |');
    for (const r of report.leaves) {
      out.push(`| #${r.issue.number} | ${r.downstream} | ${hasLabel(r.issue, 'priority:high') ? '✓' : ''} | ${labelsWith(r.issue, 'model:')} | ${cell(r.issue.milestone?.title ?? '—')} | ${refs(r.targets)} | ${cell(r.issue.title)} |`);
    }
  }

  out.push('', '## ボトルネック（進行中・レビュー中・承認待ち・所有者作業・Blocked: の保留）', '');
  if (report.bottlenecks.length === 0) out.push('なし');
  else {
    out.push('| Issue | 状態 | 下流 | priority:high | 目標 | タイトル |', '| --- | --- | --- | --- | --- | --- |');
    for (const r of report.bottlenecks) {
      out.push(`| #${r.issue.number} | ${cell(r.waitingOn.join(' '))} | ${r.downstream} | ${hasLabel(r.issue, 'priority:high') ? '✓' : ''} | ${refs(r.targets)} | ${cell(r.issue.title)} |`);
    }
  }

  const warnings = [
    ...unattended.map(u => `状態ラベルも claim もない依存先: #${u.issue.number}（${refs(u.waiting)} の worker が待っている。${cell(u.issue.title)}）`),
    ...report.cycles.map(c => `循環依存: ${[...c, c[0]!].map(n => `#${n}`).join(' → ')}`),
    ...report.unknownDependencies.map(u => `存在しない依存先: #${u.from} → #${u.to}（Issue 一覧にない。PR 番号や誤記の可能性）`),
    ...report.targets.filter(t => t.missing).map(t => `目標 #${t.number} は開いている Issue にない`),
  ];
  if (warnings.length) out.push('', '## 警告', '', ...warnings.map(w => `- ${w}`));
  return out.join('\n') + '\n';
}
