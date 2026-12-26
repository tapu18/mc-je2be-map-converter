// Fields returned by gh pr list/view --json statusCheckRollup (CheckRun or StatusContext).
export interface Check {
  name?: string;
  workflowName?: string;
  context?: string;
  status?: string;
  conclusion?: string;
  state?: string;
  startedAt?: string;
  completedAt?: string;
  createdAt?: string;
  detailsUrl?: string;
  /** StatusContext's counterpart of detailsUrl. */
  targetUrl?: string;
}

function job(check: Check): { source: string; id: bigint } | undefined {
  const match = /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/actions\/runs\/\d+(?:\/attempts\/\d+)?\/job\/(\d+)$/.exec(check.detailsUrl ?? '');
  return match ? { source: match[1]!, id: BigInt(match[2]!) } : undefined;
}

/** The Actions job of a check in `repo` (owner/name), or undefined for other providers and repositories. */
export function actionsJob(check: Check, repo: string): string | undefined {
  const found = job(check);
  return found && found.source.toLowerCase() === `https://github.com/${repo}`.toLowerCase() ? String(found.id) : undefined;
}

/** The Actions run of a check in `repo`, or undefined for other providers and repositories. */
export function actionsRun(check: Check, repo: string): number | undefined {
  if (actionsJob(check, repo) === undefined) return undefined;
  return Number(/\/actions\/runs\/(\d+)/.exec(check.detailsUrl!)![1]);
}

function compare(a: Check, b: Check, useJobId: boolean): number {
  const aj = job(a), bj = job(b);
  // Job IDs also order queued reruns, whose startedAt may still be the zero date.
  if (useJobId && aj && bj && aj.id !== bj.id) return aj.id > bj.id ? 1 : -1;
  const time = (check: Check): number => {
    for (const value of [check.startedAt, check.createdAt, check.completedAt]) {
      const parsed = Date.parse(value ?? '');
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
  };
  const at = time(a), bt = time(b);
  return at && bt ? at - bt : 0;
}

export function latestChecks(checks: Check[]): Check[] {
  const groups = new Map<string, Check[]>();
  for (const [index, check] of checks.entries()) {
    const key = check.context !== undefined ? JSON.stringify(['context', check.context])
      : check.name !== undefined ? JSON.stringify(['run', check.workflowName ?? '', check.name]) : `unknown:${index}`;
    const group = groups.get(key) ?? [];
    group.push(check);
    groups.set(key, group);
  }
  // Keep every entry that cannot be proven older than another entry in its group.
  // Unknown/equal ordering must not hide a failure or a pending check.
  return [...groups.values()].flatMap(group => {
    // Use one ordering for the whole group, including checks from external providers.
    const source = job(group[0]!)?.source;
    const useJobId = source !== undefined && group.every(check => job(check)?.source === source);
    return group.filter(check => !group.some(other => compare(other, check, useJobId) > 0));
  });
}

export function checkSucceeded(check: Check): boolean {
  return check.status ? check.status === 'COMPLETED' && ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(check.conclusion ?? '')
    : check.state === 'SUCCESS';
}

export function checkPending(check: Check): boolean {
  return check.status ? check.status !== 'COMPLETED' : ['PENDING', 'EXPECTED'].includes(check.state ?? '');
}

export function checksSucceeded(checks: Check[]): boolean {
  const latest = latestChecks(checks);
  return latest.length > 0 && latest.every(checkSucceeded);
}
