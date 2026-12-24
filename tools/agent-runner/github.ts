import { activeClaims, dependencies, hasLabel, isBaseEvent, mainlineConclusion } from './policy.ts';
import type { Issue, PullRequest, WorkflowRun } from './policy.ts';
import { command, CommandError } from './process.ts';
import type { Context } from './context.ts';
import type { Task } from './state.ts';

export type GitHub = ReturnType<typeof createGitHub>;

/** git / gh access for the configured repository, and who may claim or instruct on its issues. */
export function createGitHub({ config, root, signal }: Pick<Context, 'config' | 'root' | 'signal'>) {
  const gh = (args: string[]) => command('gh', [...args, '--repo', config.repo], { cwd: root, signal });
  const json = async <T>(args: string[]): Promise<T> => JSON.parse(await gh(args)) as T;
  const issue = (number: number) => json<Issue>(['issue', 'view', String(number), '--json', 'number,title,body,state,labels,comments']);
  // gh includes workflowName, name/context, timestamps and detailsUrl inside statusCheckRollup.
  const prs = (task: Task) => json<PullRequest[]>(['pr', 'list', '--head', task.branch, '--state', 'all', '--json',
    'number,state,isDraft,baseRefName,headRefName,headRefOid,mergeStateStatus,reviewDecision,labels,closingIssuesReferences,statusCheckRollup']);
  const ciRuns = (pr: PullRequest) => json<WorkflowRun[]>(['run', 'list', '--workflow', 'ci.yml', '--branch', pr.headRefName, '--limit', '100', '--json', 'headSha,event,status,conclusion']);
  // Push and nightly schedule runs on the base, newest first. A failed schedule run is judged by
  // its mainline jobs so that quarantine-* failures alone do not make the base red (#1086).
  const baseRuns = async () => {
    const runs = (await json<WorkflowRun[]>(['run', 'list', '--workflow', 'ci.yml', '--branch', config.base, '--limit', '100', '--json', 'databaseId,attempt,headSha,event,status,conclusion']))
      .filter(run => isBaseEvent(run.event));
    for (const run of runs) {
      if (run.status !== 'completed') continue;
      if (run.event === 'schedule' && run.conclusion === 'failure' && run.databaseId !== undefined) {
        const { jobs } = await json<{ jobs: { name: string; conclusion: string | null }[] }>(['run', 'view', String(run.databaseId), '--json', 'jobs']);
        run.conclusion = mainlineConclusion(jobs);
      }
      // Only the newest completed run that is not cancelled decides; older ones need no lookup.
      if (run.conclusion !== 'cancelled') break;
    }
    return runs;
  };
  // Runs of the OS check on the base, newest first. Only watched by converter-os.ts; it does not decide merges (#1296).
  const converterRuns = () => json<WorkflowRun[]>(['run', 'list', '--workflow', 'converter-os.yml', '--branch', config.base, '--limit', '50', '--json', 'databaseId,attempt,headSha,event,status,conclusion']);
  const git = (args: string[]) => command('git', args, { cwd: root, signal });
  const api = async <T>(path: string, ...args: string[]): Promise<T> => JSON.parse(await command('gh', ['api', path, ...args], { cwd: root, signal })) as T;
  // Reuse membership decisions within one poll, then recheck on the next poll.
  const collaborators = new Map<string, boolean>();
  const isTrusted = async (comment: Issue['comments'][number]) => {
    if (comment.viewerDidAuthor === true) return true;
    const login = comment.author?.login?.toLowerCase();
    if (!login) return false;
    const cached = collaborators.get(login);
    if (cached !== undefined) return cached;
    let collaborator = true;
    try {
      await command('gh', ['api', `repos/${config.repo}/collaborators/${encodeURIComponent(login)}`, '--silent'], { cwd: root, signal });
    } catch (error) {
      // An unavailable lookup must not look like a removed claim.
      if (!(error instanceof CommandError && error.exitCode === 1 && /\(HTTP 404\)\s*$/.test(error.message))) throw error;
      collaborator = false;
    }
    collaborators.set(login, collaborator);
    return collaborator;
  };
  const claimsOf = async ({ comments }: Issue) => {
    const trusted = [];
    for (const comment of comments) {
      if (/^claim(?:-cancelled)?:/m.test(comment.body) && await isTrusted(comment)) trusted.push(comment);
    }
    return activeClaims(trusted);
  };
  const hasMarker = async ({ comments }: Issue, marker: string) => {
    for (const comment of comments) {
      if (comment.body.includes(marker) && await isTrusted(comment)) return true;
    }
    return false;
  };
  const ready = async () => {
    const list = (milestone?: string) => json<Issue[]>(['issue', 'list', '--state', 'open', '--label', 'status:ready', '--limit', '100',
      ...(milestone ? ['--milestone', milestone] : []), '--json', 'number,title,body,state,labels,comments']);
    // gh filters one milestone per call. Issues are unique per milestone, but dedupe defensively.
    const lists = config.milestones ? await Promise.all(config.milestones.map(list)) : [await list()];
    const items = [...new Map(lists.flat().map(item => [item.number, item])).values()];
    // Across milestones, priority:high first, then issue number; the configured order is not a key.
    return items.sort((a, b) => Number(hasLabel(b, 'priority:high')) - Number(hasLabel(a, 'priority:high')) || a.number - b.number);
  };
  const eligible = async (item: Issue) => {
    if (['owner-task', 'needs-approval', 'status:blocked', 'status:paused', 'status:in-progress', 'status:in-review'].some(label => hasLabel(item, label)) || (await claimsOf(item)).length) return false;
    for (const number of dependencies(item.body)) if ((await issue(number)).state !== 'CLOSED') return false;
    return true;
  };
  const status = async (number: number, next: string) => {
    const current = await issue(number);
    const remove = current.labels.map(l => l.name).filter(name => name.startsWith('status:') && name !== next);
    await gh(['issue', 'edit', String(number), '--add-label', next, ...remove.flatMap(name => ['--remove-label', name])]);
  };
  const comment = (number: number, body: string) => gh(['issue', 'comment', String(number), '--body', body]);
  return { gh, git, api, json, issue, prs, ciRuns, baseRuns, converterRuns, isTrusted, claimsOf, hasMarker, ready, eligible, status, comment,
    /** Call once per poll so membership changes take effect. */
    forgetCollaborators: () => collaborators.clear() };
}
