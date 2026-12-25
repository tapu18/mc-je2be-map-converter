// 締めの Issue の未完了依存ツリーと着手可能な葉を表示する（読み取り専用、#612）。
//   npm run blockers -- 420 423     （#420 の形でもよい）
// GitHub の Issue・ラベルは変更しない。優先度付けの補助で、priority:high は付けない。
import { execFileSync } from 'node:child_process';
import { validateConfig } from './agent-runner/config.ts';
import { createGitHub } from './agent-runner/github.ts';
import type { Issue } from './agent-runner/policy.ts';
import { analyzeBlockers, formatReport, unattendedDependencies } from './milestone-blockers-graph.ts';
import type { GraphIssue } from './milestone-blockers-graph.ts';

const targets = process.argv.slice(2).map(arg => Number(arg.replace(/^#/, '')));
if (targets.length === 0 || targets.some(n => !Number.isInteger(n) || n <= 0)) {
  console.error('使い方: npm run blockers -- <Issue番号> [<Issue番号> ...]');
  process.exit(2);
}

function gh(args: string[]): string {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const open = JSON.parse(gh(['issue', 'list', '--state', 'open', '--limit', '2000', '--json', 'number,title,body,state,labels,milestone,comments'])) as (GraphIssue & Issue)[];
const closed = (JSON.parse(gh(['issue', 'list', '--state', 'closed', '--limit', '5000', '--json', 'number'])) as { number: number }[]).map(i => i.number);
// PR 番号を依存に書いた場合も「存在しない」とは扱わない。
const prs = (JSON.parse(gh(['pr', 'list', '--state', 'all', '--limit', '5000', '--json', 'number'])) as { number: number }[]).map(p => p.number);

// claim は管理プログラムと同じ規則で読む（collaborator のコメントだけ）。
const { nameWithOwner: repo } = JSON.parse(gh(['repo', 'view', '--json', 'nameWithOwner'])) as { nameWithOwner: string };
const { claimsOf } = createGitHub({ config: validateConfig({ repo }), root: process.cwd(), signal: new AbortController().signal });
const claimed = new Set<number>();
for (const issue of open) if ((await claimsOf(issue)).length) claimed.add(issue.number);

process.stdout.write(formatReport(analyzeBlockers(open, [...closed, ...prs], targets), unattendedDependencies(open, claimed)));
