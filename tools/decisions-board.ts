// 所有者の判断の受付（ピン留めの Issue）の本文を、開いている Issue から組み立てる。
// 役割と運用は docs/roles.md の「判断の受付」。
import { activeClaims, blockedReasons, dependencies, hasLabel } from './agent-runner/policy.ts';
import type { Issue } from './agent-runner/policy.ts';
import { recoverySteps } from './agent-runner/self-update.ts';
import { existsSync, readFileSync } from 'node:fs';

export type BoardIssue = Pick<Issue, 'number' | 'title' | 'body' | 'labels' | 'comments'>;

export const approvalLabel = 'needs-approval';
export const ownerTaskLabel = 'owner-task';
export const boardLabel = 'owner-inbox';
export const boardTitle = '所有者の判断の受付';

interface Entry {
  issue: BoardIssue;
  question: string;
  recommendation: string | undefined;
  waitingOn: number[];
  blocks: number[];
}

// 見出しの直後の、最初の空でない行（箇条書きの記号は落とす）。
export function sectionFirstLine(body: string, heading: string): string | undefined {
  const lines = body.split('\n');
  const start = lines.findIndex(line => new RegExp(`^#{1,6}\\s+${heading}\\s*$`).test(line.trim()));
  if (start < 0) return undefined;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line)) return undefined;
    const text = line.trim().replace(/^(?:[-*]|\d+\.)\s+/, '');
    if (text) return text;
  }
  return undefined;
}

function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function refs(numbers: number[], limit = 6): string {
  if (numbers.length === 0) return '—';
  const shown = numbers.slice(0, limit).map(n => `#${n}`).join(' ');
  return numbers.length > limit ? `${shown} ほか${numbers.length - limit}件` : shown;
}

// 回答は Markdown のまま保持する（\| や <br> を再エスケープしない）。
// 生の改行で続けた回答も読み、出力時に表内の改行へ変換する。
export function parseOwnerAnswers(body: string): Map<number, string> {
  const answers = new Map<number, string>();
  const section = body.split(/^## 1\. /m)[1]?.split(/^## /m)[0];
  if (!section) return answers;
  const lines = section.split('\n');
  let answerColumn = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\|\s*Issue\s*\|/.test(line)) {
      answerColumn = line.split('|').map(s => s.trim())[5] === '所有者の回答';
      continue;
    }
    if (!answerColumn || !/^\|\s*#\d+\s*\|/.test(line)) continue;
    let row = line;
    while (i + 1 < lines.length && lines[i + 1]!.trim() && !/^\s*[|#]/.test(lines[i + 1]!)) {
      row += '\n' + lines[++i]!;
    }
    const cells = row.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/);
    const number = Number(cells[0]!.trim().slice(1));
    const answer = cells.slice(4).join('|').trim();
    if (answer) answers.set(number, answer);
  }
  return answers;
}

function answerCell(answer: string): string {
  return answer.replace(/(?<!\\)\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

/** The runner's unresolved self-update hold, as saved in `.git/agent-runner/state.json` (`selfUpdate`). */
export interface RunnerHold { at: number; base?: string; blocked: string[] }

/**
 * Reads the self-update hold from the runner's state file. Returns undefined when the file does not
 * exist (CI, other machines), cannot be parsed, or holds no blocked reasons (the hold was resolved).
 */
export function readRunnerHold(statePath: string): RunnerHold | undefined {
  if (!existsSync(statePath)) return undefined;
  try {
    const hold = (JSON.parse(readFileSync(statePath, 'utf8')) as { selfUpdate?: Partial<RunnerHold> }).selfUpdate;
    if (!hold || !Array.isArray(hold.blocked) || hold.blocked.length === 0 || typeof hold.at !== 'number') return undefined;
    return { at: hold.at, ...(typeof hold.base === 'string' ? { base: hold.base } : {}), blocked: hold.blocked.map(String) };
  } catch { return undefined; }
}

export const runnerHoldHeading = '**注意：管理プログラムの更新が保留されています**';

/** Notice placed at the top of the board while an owner action is needed. Empty when nothing to do. */
export function runnerHoldNotice(hold: RunnerHold | undefined): string[] {
  if (!hold) return [];
  const recovery = recoverySteps(hold.base ?? 'main', hold.blocked);
  // Holds that clear by themselves (a running CLI) do not need the owner.
  if (!recovery.ownerAction) return [];
  return [
    `> ${runnerHoldHeading}（${new Date(hold.at).toISOString().replace(/\.\d+Z$/, 'Z')} 時点、管理プログラムの状態ファイルより）`,
    `> 理由：${cell(hold.blocked.join('、'))}`,
    '> 復旧手順（管理プログラムは npm install / npm ci を自動では行いません）：',
    ...recovery.steps.map((step, index) => `> ${index + 1}. ${cell(step)}`),
    '> 解消すると、次の `npm run decisions -- --update` でこの欄は消えます。',
    '',
  ];
}

/**
 * A claimed worker's hold without approval. Workers often add status:blocked without
 * removing status:in-progress (#820), so tolerate that one extra status label (#1070).
 */
function isClaimedWorkerHold(issue: BoardIssue): boolean {
  return hasLabel(issue, 'status:blocked') && !hasLabel(issue, approvalLabel) &&
    issue.labels.every(l => !l.name.startsWith('status:') || l.name === 'status:blocked' || l.name === 'status:in-progress');
}

export function buildBoard(open: BoardIssue[], generatedAt: string, previousBody = '', hold?: RunnerHold): string {
  const answers = parseOwnerAnswers(previousBody);
  const openNumbers = new Set(open.map(issue => issue.number));
  const blockedBy = new Map<number, number[]>();
  for (const issue of open) {
    for (const dep of dependencies(issue.body)) {
      if (!openNumbers.has(dep)) continue;
      blockedBy.set(dep, [...(blockedBy.get(dep) ?? []), issue.number]);
    }
  }
  const entry = (issue: BoardIssue): Entry => ({
    issue,
    question: sectionFirstLine(issue.body, '問い') ?? issue.title,
    recommendation: sectionFirstLine(issue.body, '推奨'),
    waitingOn: dependencies(issue.body).filter(dep => openNumbers.has(dep)),
    blocks: (blockedBy.get(issue.number) ?? []).sort((a, b) => a - b),
  });
  const decisions = open.filter(issue => hasLabel(issue, approvalLabel) && !hasLabel(issue, boardLabel)).map(entry);
  // 止めている Issue が多い順。同数なら古い順。
  const byImpact = (a: Entry, b: Entry) => b.blocks.length - a.blocks.length || a.issue.number - b.issue.number;
  const ready = decisions.filter(e => e.waitingOn.length === 0).sort(byImpact);
  const waiting = decisions.filter(e => e.waitingOn.length > 0).sort(byImpact);
  const tasks = open.filter(issue => !hasLabel(issue, boardLabel)).flatMap(issue => {
    if (hasLabel(issue, ownerTaskLabel)) return [{ ...entry(issue), reasons: [] }];
    if (!isClaimedWorkerHold(issue) || !activeClaims(issue.comments).length) return [];
    const e = entry(issue);
    // 閉じた依存先の Depends on: 行は残っていてよい。開いている依存先があれば依存待ちとして扱う（#1070）。
    if (e.waitingOn.length) return [];
    const reasons = blockedReasons(issue.body);
    return reasons.length ? [{ ...e, reasons }] : [];
  }).sort(byImpact);

  const out: string[] = [
    '所有者が判断すること・すべきことの一覧です。PM が `npm run decisions -- --update` で更新します。「所有者の回答」欄以外は自動更新で上書きされます。',
    '',
    ...runnerHoldNotice(hold),
    '**答え方**：表の「所有者の回答」欄を直接編集して埋めるか、従来どおりこのIssueに `#番号: 答え` の形でコメントしてください（例：`#119: 案2。ただし…`）。自由な文章でも、チャットでも構いません。回答内の改行は `<br>`、パイプ文字は `\\|` と書けます。PM が判断のIssueに記録し、コメントで受けた回答には「記録しました」と返信します。',
    '',
    `## 1. 判断できるもの（${ready.length}件）`,
    '',
    '材料がそろっていて、答えればすぐ作業が進むものです。止めている Issue が多い順に並べています。',
    '',
  ];
  if (ready.length === 0) out.push('なし');
  else {
    out.push('| Issue | 問い | PM の推奨 | 止めている Issue | 所有者の回答 |', '| --- | --- | --- | --- | --- |');
    for (const e of ready) out.push(`| #${e.issue.number} | ${cell(e.question)} | ${cell(e.recommendation ?? '（未記入）')} | ${refs(e.blocks)} | ${answerCell(answers.get(e.issue.number) ?? '')} |`);
  }
  out.push('', `## 2. 所有者の作業（${tasks.length}件）`, '', '実クライアントでのプレイ確認、作者への依頼、worker が結果を待っている作業などです。', '');
  if (tasks.length === 0) out.push('なし');
  else {
    out.push('| Issue | 内容 | 待っているもの |', '| --- | --- | --- |');
    for (const e of tasks) out.push(`| #${e.issue.number} | ${cell(e.question)} | ${cell(e.reasons.join(' / ')) || refs(e.waitingOn)} |`);
  }
  out.push('', `## 3. 調査待ち（${waiting.length}件）`, '', '判断はまだ要りません。調査が終わると 1 に移ります。', '');
  if (waiting.length === 0) out.push('なし');
  else {
    out.push('| Issue | 問い | 待っている調査 |', '| --- | --- | --- |');
    for (const e of waiting) out.push(`| #${e.issue.number} | ${cell(e.question)} | ${refs(e.waitingOn)} |`);
  }
  out.push('', `更新：${generatedAt}`);
  return out.join('\n') + '\n';
}
