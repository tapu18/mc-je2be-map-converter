import { checkPending, checksSucceeded, latestChecks } from './checks.ts';
import type { Check } from './checks.ts';
import type { Task } from './state.ts';

export interface Issue {
  number: number;
  title: string;
  body: string;
  state: string;
  labels: { name: string }[];
  comments: { body: string; author: { login: string } | null; viewerDidAuthor: boolean }[];
}

export interface PullRequest {
  number: number;
  state: string;
  isDraft: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  mergeStateStatus: string;
  reviewDecision: string;
  labels: { name: string }[];
  closingIssuesReferences: { number: number }[];
  statusCheckRollup: Check[];
}

export interface WorkflowRun {
  databaseId?: number;
  attempt?: number;
  headSha: string;
  event: string;
  status: string;
  conclusion: string | null;
}

export function hasLabel(issue: Pick<Issue, 'labels'>, name: string): boolean {
  return issue.labels.some(label => label.name === name);
}

function afterDependencyNote(text: string): string {
  if (!/^[（(]/.test(text)) return text;
  let depth = 0;
  for (const bracket of text.matchAll(/[（）()]/g)) {
    depth += /^[（(]/.test(bracket[0]) ? 1 : -1;
    if (depth === 0) return text.slice(bracket.index + 1).trimStart();
  }
  return '';
}

export function dependencies(body: string): number[] {
  const result = new Set<number>();
  let section = false;
  for (const line of body.split('\n')) {
    if (/^#{1,6}\s/.test(line)) section = /^#{1,6}\s+(依存|Dependencies)\s*$/i.test(line.trim());
    const entry = section ? line.trim().replace(/^(?:[-+*]|\d+[.)])\s+/, '') : line.trim();
    const field = /^(?:Depends on|依存)\s*[:：]\s*/i.exec(entry);
    if (!field && !section) continue;

    let remaining = field ? entry.slice(field[0].length) : entry;
    while (remaining) {
      const issue = /^#(\d+)\b/.exec(remaining);
      if (!issue) break;
      result.add(Number(issue[1]));
      const tail = afterDependencyNote(remaining.slice(issue[0].length).trimStart());
      const separator = /^[,，、]\s*/.exec(tail);
      if (!separator) break;
      remaining = tail.slice(separator[0].length);
    }
  }
  return [...result];
}

export function activeClaims(comments: Pick<Issue['comments'][number], 'body'>[]): string[] {
  const claims = new Set<string>();
  for (const comment of comments) {
    for (const line of comment.body.split('\n')) {
      const claim = /^claim:\s*(\S+)/.exec(line);
      const cancelled = /^claim-cancelled:\s*(\S+)/.exec(line);
      if (claim?.[1]) claims.add(claim[1]);
      if (cancelled?.[1]) claims.delete(cancelled[1]);
    }
  }
  return [...claims];
}

export function isBlockedWithoutApproval(item: Pick<Issue, 'labels'>): boolean {
  return hasLabel(item, 'status:blocked') && !hasLabel(item, 'needs-approval') &&
    !item.labels.some(l => l.name.startsWith('status:') && l.name !== 'status:blocked');
}

export function blockedReasons(body: string | null): string[] {
  return Array.from((body ?? '').matchAll(/^[ \t]*Blocked[ \t]*[:：](.*)$/gim), match => match[1]!.trim());
}

export function isDependencyBlocked(item: Pick<Issue, 'labels'> & { body: string | null }): boolean {
  return isBlockedWithoutApproval(item) && blockedReasons(item.body).length === 0;
}

/**
 * A claimed worker's own dependency wait. Workers often add status:blocked without
 * removing status:in-progress (#820), so tolerate that one extra status label here.
 * Unclaimed issues keep the stricter isDependencyBlocked.
 */
export function isWorkerDependencyBlocked(item: Pick<Issue, 'labels'> & { body: string | null }): boolean {
  return hasLabel(item, 'status:blocked') && !hasLabel(item, 'needs-approval') &&
    item.labels.every(l => !l.name.startsWith('status:') || l.name === 'status:blocked' || l.name === 'status:in-progress') &&
    blockedReasons(item.body).length === 0;
}

/** Marks an owner-task notice for one set of closed dependencies, so added dependencies notify again (#820). */
export function ownerDependenciesMarker(deps: number[]): string {
  return `<!-- agent-runner-owner-dependencies-closed:${[...new Set(deps)].sort((a, b) => a - b).join(',')} -->`;
}

/** Same value as `fullLabel` in tools/server-test-plan.ts: the PR must pass every server test before it merges. */
export const fullPrLabel = 'ci:full';
/** The ci.yml job that fails until the runner gives the PR its turn to run every server test (#1689). */
export const fullQueueJob = '全件の順番待ち';
/** The commit status that gives the turn. Its description names the one run attempt that may start. */
export const fullTurnContext = 'ci:full turn';
export const fullTurnText = (run: number, attempt: number) => `run ${run} attempt ${attempt}`;

/** The outcome of the queue job on the PR's head: SUCCESS once the full run had its turn, or needed none. */
export function fullQueueResult(pr: Pick<PullRequest, 'statusCheckRollup'>): 'waiting' | 'passed' | 'pending' | undefined {
  const checks = latestChecks(pr.statusCheckRollup).filter(check => check.name === fullQueueJob);
  if (checks.some(checkPending)) return 'pending';
  if (checks.some(check => check.conclusion === 'FAILURE')) return 'waiting';
  return checks.length && checks.every(check => check.conclusion === 'SUCCESS') ? 'passed' : undefined;
}

/** The latest checks that failed. Waiting for a turn is not a failure a worker could fix. */
export function failures(pr: Pick<PullRequest, 'statusCheckRollup'>): Check[] {
  return latestChecks(pr.statusCheckRollup).filter(check =>
    !(check.name === fullQueueJob && check.conclusion === 'FAILURE') &&
    ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes((check.conclusion ?? check.state ?? '').toUpperCase()));
}

const checkName = (check: Check) => check.name ?? check.context ?? '名前不明のチェック';

export function failedChecks(pr: Pick<PullRequest, 'statusCheckRollup'>): string[] {
  return failures(pr).map(checkName);
}

/** Failed checks with their job URLs, for the worker that has to fix them (#1345). */
export function failedCheckLinks(pr: PullRequest): string[] {
  return failures(pr).map(check => {
    const url = check.detailsUrl ?? check.targetUrl;
    return checkName(check) + (url ? `（${url}）` : '');
  });
}

export function checksFailed(pr: Pick<PullRequest, 'statusCheckRollup'>): boolean {
  return failedChecks(pr).length > 0;
}

/** The newest pull_request CI run for the PR's head. Runs are newest first. */
export function headRun(pr: PullRequest, runs: WorkflowRun[]): WorkflowRun | undefined {
  return runs.find(run => run.headSha === pr.headRefOid && run.event === 'pull_request');
}

/** A worker is needed whatever the CI says: conflicts even keep GitHub from starting it. */
export function needsWorkerNow(pr: PullRequest): boolean {
  return pr.mergeStateStatus === 'DIRTY' || pr.reviewDecision === 'CHANGES_REQUESTED';
}

/**
 * CI for the head is still running and only its result can move the PR (#1345). A failure seen
 * meanwhile also waits: the list is complete, and `gh run rerun` accepted, only after the run ends.
 * A PR queued for its full run waits too, unless something else failed: full-queue.ts moves it (#1689).
 */
export function waitsForCi(pr: PullRequest, runs: WorkflowRun[]): boolean {
  if (needsWorkerNow(pr)) return false;
  if (fullQueueResult(pr) === 'waiting' && !checksFailed(pr)) return true;
  const run = headRun(pr, runs);
  return (run !== undefined && run.status !== 'completed') || latestChecks(pr.statusCheckRollup).some(checkPending);
}

/**
 * A draft's worker may have started a manual run of any workflow on the head and exited; only its result
 * can move the PR (#1394). A ready PR does not wait: manual runs never decide merges.
 */
export function waitsForManualRun(pr: PullRequest, runs: WorkflowRun[]): boolean {
  return pr.isDraft && !needsWorkerNow(pr) &&
    runs.some(run => run.headSha === pr.headRefOid && run.event === 'workflow_dispatch' && run.status !== 'completed');
}

export function canMerge(issue: Issue, pr: PullRequest, base: string, runs: WorkflowRun[]): boolean {
  return issue.state === 'OPEN' && !['needs-approval', 'status:blocked', 'status:paused'].some(label => hasLabel(issue, label)) &&
    pr.closingIssuesReferences.some(ref => ref.number === issue.number) && mergeablePr(pr, base, runs);
}

/** The conditions on the PR itself, shared with quarantine PRs, which close no issue (quarantine.ts). */
export function mergeablePr(pr: PullRequest, base: string, runs: WorkflowRun[]): boolean {
  if (pr.state !== 'OPEN' || pr.isDraft || pr.baseRefName !== base || pr.mergeStateStatus !== 'CLEAN' ||
      pr.reviewDecision === 'CHANGES_REQUESTED' || hasLabel(pr, 'needs-approval')) return false;
  // Do not accept a previous success when a rerun is pending or failed.
  const run = headRun(pr, runs);
  if (!run || run.status !== 'completed' || run.conclusion !== 'success' || !pr.statusCheckRollup.length) return false;
  // A success from before the label was added ran only the smoke tests.
  if (hasLabel(pr, fullPrLabel) && fullQueueResult(pr) !== 'passed') return false;
  return checksSucceeded(pr.statusCheckRollup);
}

/** Only pushes (npm run check) judge the base. Scheduled full runs file issues without stopping merges (#1343, full-ci.ts). */
export const isBaseEvent = (event: string) => event === 'push';

// Nightly runs also run quarantined jobs (`servers / quarantine-*`), whose failures do not
// make the base red. Judge a run by its mainline jobs only (#1086).
export const isQuarantineJob = (name: string) => /(^|\/\s*)quarantine-/.test(name);
export function mainlineConclusion(jobs: { name: string; conclusion: string | null }[]): 'success' | 'failure' {
  const bad = ['failure', 'cancelled', 'timed_out', 'startup_failure', 'action_required'];
  return jobs.some(job => !isQuarantineJob(job.name) && bad.includes(job.conclusion ?? '')) ? 'failure' : 'success';
}

// Runs are newest first and belong to one branch. A newer push can supersede a
// cancellation even while its own CI is still pending.
export function latestBaseRun(runs: WorkflowRun[], counts: (event: string) => boolean = isBaseEvent): WorkflowRun | undefined {
  const latestBase = runs.findIndex(run => counts(run.event));
  return runs.find((run, index) => counts(run.event) && run.status === 'completed' &&
    (run.conclusion !== 'cancelled' || index === latestBase));
}

// Markdown under docs/ or at the top level is not read by `npm run check` or the
// server tests (tools/server-test-plan.ts), so it cannot break a merged PR. Other
// paths, including data under docs/ such as compatibility.jsonl, can (#807).
export const inertBaseChange = (path: string) => path.endsWith('.md') && (path.startsWith('docs/') || !path.includes('/'));

export type BaseMergeDecision = 'merge' | 'update' | 'wait';

// The PR CI tested the PR merged into the base of its time. Any later non-inert base
// change can break the merge without touching the same file (#788 after #791), so
// update the branch and wait for CI again. Inert changes alone never trigger an update,
// and a branch that contains the base has no base changes, so updates do not repeat.
export function baseMergeDecision(runs: WorkflowRun[], baseChanges: string[], prChanges: string[], repairRunId?: number): BaseMergeDecision {
  const run = latestBaseRun(runs);
  const acceptsRun = run?.conclusion === 'success' ||
    (run?.conclusion === 'failure' && (run.attempt ?? 0) > 1 && repairRunId !== undefined && run.databaseId === repairRunId);
  if (!acceptsRun) return 'wait';
  return baseChanges.some(path => !inertBaseChange(path) || prChanges.includes(path)) ? 'update' : 'merge';
}

// An open issue whose title names the failed base run (runner-made or filed by a worker
// following docs/workflow.md) is the recovery issue for that run (#799 after #797).
export function recoveryIssueFor(issues: Pick<Issue, 'number' | 'title'>[], runId: number): number | undefined {
  const token = new RegExp(`(^|[^0-9])${runId}([^0-9]|$)`);
  return issues.filter(item => token.test(item.title)).sort((a, b) => a.number - b.number)[0]?.number;
}

/** How often the runner tries to start a pull_request CI that never registered before it only reports (#1291). */
export const missingCiMaxRestarts = 2;
const missingCiWaitMs = 15 * 60_000;

/** No pull_request CI for 15 minutes since the head was first seen or since the last attempt to start it. */
export function missingCiTooLong(missing: Task['missingPrCi'], now = Date.now()): boolean {
  return missing !== undefined && now - Math.max(missing.since, missing.restarts?.at(-1)?.at ?? 0) >= missingCiWaitMs;
}

/** PRs the runner can no longer move because their CI stays unregistered; PM reports them. */
export function stuckPrs(tasks: Task[], now = Date.now()): string[] {
  return tasks.flatMap(({ issue, phase, missingPrCi: missing }) =>
    phase === 'review' && missing && (missing.restarts?.length ?? 0) >= missingCiMaxRestarts && missingCiTooLong(missing, now)
      ? [`#${issue} の PR #${missing.pr}（head ${missing.headSha}）：pull_request の CI が登録されず、起こし直し ${missingCiMaxRestarts} 回でも復旧しない`] : []);
}

/** The latest attempt the runner may start by itself for a job GitHub never gave a runner (#1245). */
export const unacquiredRunnerMaxAttempt = 5;

/** A job from repos/{repo}/actions/jobs/{id}, and the annotations of its check run. */
export interface JobDetails {
  run_id: number;
  run_attempt: number;
  conclusion: string | null;
  steps?: unknown[];
}

/**
 * GitHub cancels a job it cannot assign to a hosted runner (macOS capacity, #1245): no step starts
 * and the check run carries this failure annotation. Such a failure says nothing about the code.
 */
export function runnerNotAcquired(job: JobDetails, annotations: { message?: string | null; annotation_level?: string }[]): boolean {
  return ['cancelled', 'failure'].includes(job.conclusion ?? '') && (job.steps ?? []).length === 0 &&
    annotations.some(note => /The job was not acquired by Runner/i.test(note.message ?? ''));
}
