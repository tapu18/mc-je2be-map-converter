import { checkSucceeded, latestChecks } from './agent-runner/checks.ts';
import { cleanupMerged } from './agent-runner/cleanup.ts';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, open, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { command, CommandError } from './agent-runner/process.ts';
import { agentArguments, agentInput, AgentLaunchError, failedBeforeWork, isAgent, limitResetAt, usageLimit, validateWorkerArgs, workerPrompt } from './agent-runner/agent.ts';
import type { Agent } from './agent-runner/agent.ts';
import { followProgress } from './agent-runner/progress.ts';
import { managerConfig, managerDue, managerPrompt, managerReport, managerUrgency, urgencyCandidate } from './agent-runner/manager.ts';
import type { ManagerConfig, ManagerState, UrgencyIssue } from './agent-runner/manager.ts';
import { activeClaims, baseMergeDecision, canMerge, checksFailed, dependencies, hasLabel, isDependencyBlocked, isWorkerDependencyBlocked, latestBaseRun, ownerDependenciesMarker, recoveryIssueFor } from './agent-runner/policy.ts';
import type { Issue, PullRequest, WorkflowRun } from './agent-runner/policy.ts';
import { checkoutBlockers, codeWarning, formatSteps, recoverySteps, RESTART_EXIT_CODE, runningClis, SUPERVISED_ENV } from './agent-runner/self-update.ts';

interface Config {
  repo: string;
  agent: Agent;
  base: string;
  /** Normalized from a string or a non-empty string array. Recovery issues go to the first one. */
  milestones?: string[];
  pollSeconds: number;
  timeoutSeconds: number;
  maxAttempts: number;
  maxTotalAttempts: number;
  maxRunsPerDay: number;
  limitWaitSeconds: number;
  autoMerge: boolean;
  selfUpdate: boolean;
  agentArgs: string[];
  manager: ManagerConfig;
  workerOverrides: Record<string, { agent?: Agent; agentArgs?: string[] }>;
}
interface Task {
  issue: number;
  branch: string;
  worktree: string;
  claim: string;
  attempts: number;
  totalAttempts?: number;
  phase: 'claiming' | 'working' | 'review' | 'blocked' | 'done';
  error?: string;
  missingPrCi?: { headSha: string; since: number };
  /** Set once the worktree and branches are removed; done tasks stay so the issue is not claimed again. */
  cleaned?: boolean;
  launches?: { agent: string; args: string[]; startedAt: number; finishedAt?: number; pid?: number; counted: boolean; limited?: boolean }[];
}
interface State {
  version: 1;
  repo: string;
  day: string;
  runs: number;
  tasks: Task[];
  manager?: ManagerState;
  /** Holds per CLI: launches of that CLI wait until `until`. A `failure` hold is a launch that failed before work. */
  limits?: Partial<Record<Agent, { until: number; message: string; kind?: 'quota' | 'failure' }>>;
  codeWarning?: string;
  startupCode?: string[];
  baseRecovery?: Record<number, { rerunRequested?: true; issue?: number }>;
  /** Last self-update decision: why it was skipped, or the code it switched to. */
  selfUpdate?: { at: number; base?: string; blocked?: string[]; from?: string[]; to?: string[] };
}

const { values } = parseArgs({ options: {
  config: { type: 'string', default: 'agent-runner.json' },
  once: { type: 'boolean', default: false },
  'dry-run': { type: 'boolean', default: false },
  help: { type: 'boolean', default: false },
  report: { type: 'boolean', default: false },
} });
if (values.help) {
  console.log('npm run agents -- --config agent-runner.json [--once] [--dry-run]\nLinux/macOS, Node >=24, git, gh and an authenticated codex, claude or agy CLI required.');
  process.exit(0);
}
const abort = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => abort.abort());
const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

async function main() {
  if (process.platform === 'win32') throw new Error('Use Linux/macOS (or WSL): process-group termination is required.');
  const input: unknown = JSON.parse(await readFile(resolve(values.config!), 'utf8'));
  const config = validateConfig(input);
  validateWorkerArgs(config.agentArgs);
  agentArguments(config.agent, config.agentArgs);
  for (const override of Object.values(config.workerOverrides)) {
    const args = override.agentArgs ?? config.agentArgs;
    validateWorkerArgs(args);
    agentArguments(override.agent ?? config.agent, args);
  }
  if (config.manager.enabled) validateWorkerArgs(config.manager.agentArgs);
  const managerArgs = config.manager.enabled ? agentArguments(config.manager.agent, config.manager.agentArgs) : [];
  const workerFor = (item: Issue) => {
    const matching = Object.entries(config.workerOverrides).filter(([label]) => hasLabel(item, label));
    if (matching.length > 1) throw new AgentLaunchError(`Multiple worker overrides match issue #${item.number}: ${matching.map(([label]) => label).join(', ')}`);
    const override = matching[0]?.[1];
    const agent = override?.agent ?? config.agent;
    return { agent, args: agentArguments(agent, override?.agentArgs ?? config.agentArgs) };
  };
  const root = (await command('git', ['rev-parse', '--show-toplevel'], { cwd: process.cwd() })).trim();
  const codeAt = async (ref: string) => (await command('git', ['rev-parse', `${ref}:tools/agent-runner.ts`, `${ref}:tools/agent-runner`], { cwd: root, signal: abort.signal })).trim().split('\n');
  const startupCode = await codeAt('HEAD');
  const actualRepo = JSON.parse(await command('gh', ['repo', 'view', '--json', 'nameWithOwner'], { cwd: root, signal: abort.signal })) as { nameWithOwner: string };
  if (actualRepo.nameWithOwner.toLowerCase() !== config.repo.toLowerCase()) throw new Error('Config repo does not match the repository selected by gh in this checkout');
  const common = resolve(root, (await command('git', ['rev-parse', '--git-common-dir'], { cwd: root })).trim());
  const stateDir = join(common, 'agent-runner');
  const gh = (args: string[]) => command('gh', [...args, '--repo', config.repo], { cwd: root, signal: abort.signal });
  const json = async <T>(args: string[]): Promise<T> => JSON.parse(await gh(args)) as T;
  const issue = (number: number) => json<Issue>(['issue', 'view', String(number), '--json', 'number,title,body,state,labels,comments']);
  // gh includes workflowName, name/context, timestamps and detailsUrl inside statusCheckRollup.
  const prs = (task: Task) => json<PullRequest[]>(['pr', 'list', '--head', task.branch, '--state', 'all', '--json',
    'number,state,isDraft,baseRefName,headRefName,headRefOid,mergeStateStatus,reviewDecision,labels,closingIssuesReferences,statusCheckRollup']);
  const ciRuns = (pr: PullRequest) => json<WorkflowRun[]>(['run', 'list', '--workflow', 'ci.yml', '--branch', pr.headRefName, '--limit', '100', '--json', 'headSha,event,status,conclusion']);
  const baseRuns = () => json<WorkflowRun[]>(['run', 'list', '--workflow', 'ci.yml', '--branch', config.base, '--event', 'push', '--limit', '100', '--json', 'databaseId,attempt,headSha,event,status,conclusion']);
  const git = (args: string[]) => command('git', args, { cwd: root, signal: abort.signal });
  const api = async <T>(path: string, ...args: string[]): Promise<T> => JSON.parse(await command('gh', ['api', path, ...args], { cwd: root, signal: abort.signal })) as T;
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
      await command('gh', ['api', `repos/${config.repo}/collaborators/${encodeURIComponent(login)}`, '--silent'], { cwd: root, signal: abort.signal });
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
  const reportBaseFailure = async (run: WorkflowRun) => {
    const marker = `<!-- agent-runner-base-ci:${run.headSha} -->`;
    const associated = await api<{ number: number }[]>(`repos/${config.repo}/commits/${run.headSha}/pulls`);
    for (const pull of associated) {
      const details = await json<{ closingIssuesReferences: { number: number }[] }>(['pr', 'view', String(pull.number), '--json', 'closingIssuesReferences']);
      for (const ref of details.closingIssuesReferences) {
        const target = await issue(ref.number);
        if (!await hasMarker(target, marker))
          await gh(['issue', 'comment', String(ref.number), '--body', `${marker}\n${config.base} の push CI が ${run.conclusion} です（commit ${run.headSha}、PR #${pull.number}）。自動マージを停止します。Actions の CI を調査してください。`]);
        return;
      }
    }
    const existing = await json<{ number: number }[]>(['issue', 'list', '--state', 'all', '--search', `agent-runner base CI ${run.headSha} in:title`, '--json', 'number']);
    if (!existing.length) await gh(['issue', 'create', '--title', `agent-runner base CI ${run.headSha}`, '--body', `${marker}\n${config.base} の push CI が ${run.conclusion} です。自動マージを停止しています。Actions の CI を調査してください。`]);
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

  // Early PM triggers (#610): read-only; only issues updated since `since` are fetched in detail.
  const urgencyReasons = async (since: number): Promise<string[]> => {
    type Listed = Pick<Issue, 'number' | 'labels'> & { body: string | null; milestone: { title: string } | null; pull_request?: unknown };
    type Detailed = Issue & { author: { login: string } | null; createdAt: string; comments: (Issue['comments'][number] & { createdAt: string })[] };
    type Edit = { data: { repository: { issue: { lastEditedAt: string | null; editor: { login: string } | null } } } };
    const [owner, name] = config.repo.split('/');
    const pages = await api<Listed[][]>(`repos/${config.repo}/issues?state=open&since=${encodeURIComponent(new Date(since).toISOString())}&per_page=100`, '--paginate', '--slurp');
    const items: UrgencyIssue[] = [];
    for (const listed of pages.flat()) {
      const milestone = listed.milestone?.title ?? null;
      if (listed.pull_request || !urgencyCandidate({ ...listed, milestone }, config.milestones)) continue;
      const detail = await json<Detailed>(['issue', 'view', String(listed.number), '--json', 'number,title,body,state,labels,comments,author,createdAt']);
      const edit = (await api<Edit>('graphql', '-f', 'query=query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){lastEditedAt editor{login}}}}',
        '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${listed.number}`)).data.repository.issue;
      const times: number[] = [];
      if (await isTrusted({ body: '', author: detail.author, viewerDidAuthor: false })) times.push(Date.parse(detail.createdAt));
      if (edit.lastEditedAt && await isTrusted({ body: '', author: edit.editor, viewerDidAuthor: false })) times.push(Date.parse(edit.lastEditedAt));
      for (const comment of detail.comments) if (Date.parse(comment.createdAt) > since && await isTrusted(comment)) times.push(Date.parse(comment.createdAt));
      items.push({ number: detail.number, body: detail.body, labels: detail.labels, milestone,
        trustedActivityAt: times.length ? Math.max(...times) : undefined, claimed: (await claimsOf(detail)).length > 0 });
    }
    return managerUrgency(items, since, config.milestones);
  };

  if (values.report) {
    const state = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8')) as State;
    if (state.version !== 1 || state.repo !== config.repo || !Array.isArray(state.tasks)) throw new Error('State version/repository mismatch');
    for (const task of state.tasks) {
      const pulls = await prs(task);
      const launches = task.launches ?? [];
      console.log(JSON.stringify({ issue: task.issue, launches: launches.length, legacyAttempts: task.launches ? undefined : task.attempts, merged: pulls.some(pr => pr.state === 'MERGED'), missingPrCi: task.missingPrCi, runs: launches.map(run => ({ ...run, durationMs: run.finishedAt === undefined ? null : run.finishedAt - run.startedAt })) }));
    }
    for (const [agent, limit] of Object.entries(state.limits ?? {})) {
      console.log(JSON.stringify({ limit: agent, until: new Date(limit.until).toISOString(), active: limit.until > Date.now(), message: limit.message }));
    }
    return;
  }

  // Dry-run neither takes the lock nor creates state, claims, worktrees or CLI sessions.
  if (values['dry-run']) {
    log(`dry-run: ${config.repo}, ${config.agent}, base=${config.base}, autoMerge=${config.autoMerge}`);
    log(`milestones: ${config.milestones ? config.milestones.join(', ') : '(all)'}`);
    log(`PM: ${config.manager.enabled ? `${config.manager.agent}, interval=${config.manager.intervalSeconds}s, idle=${config.manager.runWhenIdle}, urgent=${config.manager.runWhenUrgent}, min interval=${config.manager.minIntervalSeconds}s, daily limit=${config.manager.maxRunsPerDay}` : 'disabled'}`);
    let idle = true;
    for (const item of await ready()) {
      const ok = await eligible(item);
      if (ok) idle = false;
      log(`#${item.number} ${ok ? 'eligible' : 'skip'} ${item.title}`);
    }
    if (config.manager.enabled) {
      let saved: State | undefined;
      try { saved = JSON.parse(await readFile(join(stateDir, 'state.json'), 'utf8')) as State; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const manager = saved?.manager;
      // A worker task that still needs a launch keeps the runner busy, as in the real tick.
      if (saved?.tasks.some(task => task.phase === 'claiming' || task.phase === 'working')) idle = false;
      const now = Date.now();
      if (!manager) log('PM 判定: 起動記録なし。次の巡回で起動対象');
      else {
        const reasons = await urgencyReasons(manager.lastFinishedAt ?? manager.lastStartedAt);
        for (const reason of reasons) log(`PM 前倒し理由: ${reason}`);
        const elapsed = now - Math.max(manager.lastStartedAt, manager.lastFinishedAt ?? 0);
        const verdict = !managerDue(config.manager, manager, now, idle, reasons.length > 0)
          ? (reasons.length && config.manager.runWhenUrgent ? '前倒し理由あり。最短間隔または日次上限のため待機' : '待機')
          : elapsed >= config.manager.intervalSeconds * 1000 ? '定期巡回で起動対象'
          : idle && config.manager.runWhenIdle ? '着手可能な作業なしで起動対象' : '前倒しで起動対象';
        log(`PM 判定: ${verdict}`);
      }
    }
    return;
  }
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = join(stateDir, 'lock');
  // Do not steal stale locks automatically: a crashed manager may have left a worker alive.
  const lock = await open(lockPath, 'wx', 0o600).catch(() => {
    throw new Error(`Runner lock exists: ${lockPath}. Check for surviving workers before removing it (see docs/agent-runner.md).`);
  });
  let restart = false;
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
    const statePath = join(stateDir, 'state.json');
    let state: State;
    try { state = JSON.parse(await readFile(statePath, 'utf8')) as State; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      state = { version: 1, repo: config.repo, day: '', runs: 0, tasks: [] };
    }
    if (state.version !== 1 || state.repo !== config.repo || !Array.isArray(state.tasks)) throw new Error('State version/repository mismatch');
    state.startupCode = startupCode;
    delete state.codeWarning;
    // Serialized: the CLI spawn callback saves concurrently with the main flow.
    let saving: Promise<void> = Promise.resolve();
    const save = () => saving = saving.catch(() => {}).then(async () => {
      await writeFile(`${statePath}.tmp`, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
      await rename(`${statePath}.tmp`, statePath);
    });
    const recoverBase = async (run: WorkflowRun, baseSha: string): Promise<number | undefined> => {
      const id = run.databaseId;
      if (!id || !run.attempt || run.headSha !== baseSha) return undefined;
      const recovery = ((state.baseRecovery ??= {})[id] ??= {});
      if (run.attempt === 1) {
        if (!recovery.rerunRequested) {
          // Persist the request before invoking gh: a lost response can still mean it was accepted.
          recovery.rerunRequested = true;
          await save();
          log(`${config.base} の push CI run ${id} の失敗ジョブを再実行します`);
          try { await gh(['run', 'rerun', String(id), '--failed']); }
          catch (error) { log(`run ${id} の再実行要求を確認できません。Actions で状態を確認してください: ${String(error)}`); }
        }
        return undefined;
      }

      if (recovery.issue !== undefined && (await issue(recovery.issue)).state === 'OPEN') return recovery.issue;
      const title = `agent-runner base CI run ${id}`;
      // Reuse an issue created before the GitHub response or state write was lost, or one a
      // worker filed with the run ID in its title while the rerun was pending (#797/#799).
      const existing = await json<(Pick<Issue, 'number' | 'title'> & { milestone?: { title: string } | null })[]>(['issue', 'list', '--state', 'open',
        '--search', `${id} in:title`, '--limit', '100', '--json', 'number,title,milestone']);
      let number = recoveryIssueFor(existing, id);
      if (number !== undefined && existing.find(item => item.number === number)!.title !== title) {
        // Queue a worker-filed issue like a runner-made one so the base gets repaired.
        const milestone = existing.find(item => item.number === number)!.milestone?.title;
        log(`${config.base} の push CI run ${id} の既存 Issue #${number} を復旧 Issue として使います`);
        await gh(['issue', 'edit', String(number), '--add-label', 'priority:high',
          ...(config.milestones && !config.milestones.includes(milestone ?? '') ? ['--milestone', config.milestones[0]!] : [])]);
      }
      if (number === undefined) {
        const url = (await gh(['issue', 'create', '--title', title,
          '--body', `${config.base} の push CI が再実行後も失敗しています。Actions の失敗ジョブを調べ、base CI を復旧してください。\n\n` +
            `- Run: https://github.com/${config.repo}/actions/runs/${id}\n- Commit: \`${run.headSha}\`\n- 試行: ${run.attempt}\n\n` +
            '## 完了条件\n\n- 修正 PR の CI が成功し、失敗したジョブの対象を検証できる。',
          '--label', 'status:ready', '--label', 'priority:high', '--label', 'type:bug',
          ...(config.milestones ? ['--milestone', config.milestones[0]!] : [])])).trim();
        number = Number(/\/issues\/(\d+)$/.exec(url)?.[1]);
        if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Cannot read the recovery issue number for run ${id}`);
      }
      recovery.issue = number;
      await save();
      log(`${config.base} の push CI run ${id} が再実行後も失敗。復旧 Issue #${number}`);
      return number;
    };

    // Keep the red-base decision for unrelated PRs for the rest of the tick (#533).
    let baseBlocked: { repairIssue?: number | undefined } | undefined;
    const baseBlock = async (runs: WorkflowRun[], baseSha: string): Promise<typeof baseBlocked> => {
      const latest = latestBaseRun(runs);
      const rerunPending = runs.slice(0, latest ? runs.indexOf(latest) : runs.length)
        .some(run => run.event === 'push' && run.status !== 'completed' &&
          ((run.attempt ?? 0) > 1 || (run.databaseId !== undefined && state.baseRecovery?.[run.databaseId]?.rerunRequested)));
      if (rerunPending) return {};
      if (latest?.conclusion === 'failure') return { repairIssue: await recoverBase(latest, baseSha) };
      return undefined;
    };
    const baseSafety = async (pr: PullRequest, item: Issue): Promise<boolean> => {
      if (baseBlocked && baseBlocked.repairIssue !== item.number) return false;
      const runs = await baseRuns();
      const latest = latestBaseRun(runs);
      if (!latest) { log(`${config.base} の完了した push CI がないため自動マージ停止`); return false; }
      if (latest.conclusion !== 'success' && latest.conclusion !== 'failure') {
        baseBlocked = {};
        const reason = latest.conclusion === 'cancelled' ? '（より新しい push CI がないため失敗扱い）' : '';
        const runId = latest.databaseId === undefined ? '' : ` run ${latest.databaseId}`;
        log(`${config.base} push CI${runId} ${latest.headSha}: ${latest.conclusion}${reason}。自動マージ停止`);
        await reportBaseFailure(latest);
        return false;
      }
      const currentBase = (await git(['rev-parse', `origin/${config.base}`])).trim();
      baseBlocked = await baseBlock(runs, currentBase);
      if (baseBlocked && baseBlocked.repairIssue !== item.number) return false;
      const repairRunId = latest.conclusion === 'failure' ? latest.databaseId : undefined;
      await git(['fetch', '--no-tags', 'origin', config.base, pr.headRefName]);
      const baseSha = (await git(['rev-parse', `origin/${config.base}`])).trim();
      const headSha = (await git(['rev-parse', `origin/${pr.headRefName}`])).trim();
      if (headSha !== pr.headRefOid || (repairRunId !== undefined && latest?.headSha !== baseSha)) return false;
      const ancestor = (await git(['merge-base', baseSha, headSha])).trim();
      const paths = async (from: string, to: string) => (await git(['diff', '--no-renames', '--name-only', '-z', from, to])).split('\0').filter(Boolean);
      const baseChanges = await paths(ancestor, baseSha);
      const prChanges = await paths(ancestor, headSha);
      const decision = baseMergeDecision(runs, baseChanges, prChanges, repairRunId);
      if (decision === 'wait') return false;
      if (decision === 'update') {
        log(`PR #${pr.number}: CI 後に ${config.base} が文書以外を変更（${baseChanges.length} ファイル）。ブランチを更新して CI を待ちます`);
        await gh(['pr', 'update-branch', String(pr.number)]);
        return false;
      }
      // Refuse a merge if the base moved while calculating the intersection.
      const remote = (await git(['ls-remote', 'origin', `refs/heads/${config.base}`])).split(/\s/)[0];
      return remote === baseSha;
    };

    const limited = (agent: Agent) => {
      const limit = state.limits?.[agent];
      return limit && limit.until > Date.now() ? limit : undefined;
    };
    // A quota is an account condition, not a broken setup or the task's fault: record it,
    // refund the launch and keep the runner alive for other CLIs and later ticks.
    const recordLimit = async (agent: Agent, logfile: string, error: unknown) => {
      if (!(error instanceof CommandError) || error.exitCode === null) return false;
      const message = await usageLimit(logfile);
      if (!message) return false;
      const now = Date.now();
      const reset = limitResetAt(message, now);
      // One minute of slack: reset clocks are minute-rounded.
      const until = reset !== undefined && reset > now ? reset + 60_000 : now + config.limitWaitSeconds * 1000;
      (state.limits ??= {})[agent] = { until, message: message.slice(0, 500), kind: 'quota' };
      await save();
      log(`${agent} の使用量の上限: ${new Date(until).toISOString()} まで ${agent} の起動を見送ります`);
      return true;
    };
    // An unrecognized failure before work may be an unknown quota message or an outage:
    // wait instead of exiting, so the runner survives until the condition clears.
    const holdAfterFailure = async (agent: Agent, message: string) => {
      const until = Date.now() + config.limitWaitSeconds * 1000;
      (state.limits ??= {})[agent] = { until, message: message.slice(0, 500), kind: 'failure' };
      await save();
      log(`${agent} が作業前に失敗: ${new Date(until).toISOString()} まで ${agent} の起動を見送ります。続く場合は設定とログを確認してください`);
    };
    const holdReason = (agent: Agent) => limited(agent)?.kind === 'failure' ? '起動失敗のため' : '使用量の上限で';
    const runManager = async (idle: boolean): Promise<boolean> => {
      let reasons: string[] = [];
      if (!managerDue(config.manager, state.manager, Date.now(), idle)) {
        // Fetch only when urgency alone would decide: past minIntervalSeconds and under the daily cap.
        if (!state.manager || !managerDue(config.manager, state.manager, Date.now(), idle, true)) return false;
        try { reasons = await urgencyReasons(state.manager.lastFinishedAt ?? state.manager.lastStartedAt); }
        catch (error) { log(`[PM] 前倒し条件を確認できません: ${String(error)}`); return false; }
        if (!reasons.length) return false;
      }
      if (limited(config.manager.agent)) { log(`[PM] ${config.manager.agent} は${holdReason(config.manager.agent)}見送り中`); return false; }
      const previous = state.manager;
      const day = new Date().toISOString().slice(0, 10);
      const manager: ManagerState = {
        day, runs: (previous?.day === day ? previous.runs : 0) + 1, lastStartedAt: Date.now(),
      };
      state.manager = manager;
      await save(); // Record before spawning: restarting must not repeatedly launch PM.
      const logfile = join(stateDir, `manager-${manager.lastStartedAt}.log`);
      log(`[PM] ${reasons.length ? `前倒し（${reasons.join('、')}）` : idle ? '着手可能な作業なし' : '定期巡回'}: ${config.manager.agent} 起動（本日 ${manager.runs}/${config.manager.maxRunsPerDay}）、log=${logfile}`);
      const progress = await followProgress(logfile, message => log(`[PM] ${message}`));
      try {
        await command(config.manager.agent, managerArgs, {
          onSpawn: pid => { manager.pid = pid; save().catch(error => log(`状態の保存に失敗: ${String(error)}`)); },
          cwd: root, timeoutMs: config.manager.timeoutSeconds * 1000, signal: abort.signal, log: logfile,
          input: agentInput(config.manager.agent, managerPrompt(config.repo, config.base, config.milestones?.join('、'), config.manager.instructions, join(stateDir, 'manager-latest.md')) +
            (reasons.length ? `\n\n## 今回の前倒しの理由\n${reasons.map(reason => `- ${reason}`).join('\n')}` : '') + (state.codeWarning ? `\n\n${state.codeWarning}` : '')),
        });
        const report = await managerReport(logfile);
        const document = `# PM 巡回報告\n\n${new Date().toISOString()} / ${config.manager.agent}\n\n${report}\n`;
        await writeFile(logfile.replace(/\.log$/, '.md'), document, { mode: 0o600 });
        const latest = join(stateDir, 'manager-latest.md');
        await writeFile(`${latest}.tmp`, document, { mode: 0o600 });
        await rename(`${latest}.tmp`, latest);
        log(`[PM] 完了。報告: ${latest}`);
      } catch (error) {
        manager.error = String(error);
        log(`[PM] ${manager.error}`);
        if (await recordLimit(config.manager.agent, logfile, error)) {
          // Not a PM run: keep the previous schedule so PM runs once the quota resets.
          if (previous) state.manager = previous;
          else delete state.manager;
          await save();
          return false;
        }
        if ((error instanceof CommandError && error.exitCode === 2) ||
            ['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          // Keep worker budgets and the previous PM schedule intact on invalid CLI setup.
          if (previous) state.manager = previous;
          else delete state.manager;
          await save();
          throw new AgentLaunchError(`PM CLI could not start. Fix manager configuration and restart.\n${manager.error}`);
        }
      } finally {
        await progress.close();
        // Do not overwrite the rolled-back state on startup failure.
        if (state.manager === manager) { manager.lastFinishedAt = Date.now(); await save(); }
      }
      return true;
    };
    const status = async (number: number, next: string) => {
      const current = await issue(number);
      const remove = current.labels.map(l => l.name).filter(name => name.startsWith('status:') && name !== next);
      await gh(['issue', 'edit', String(number), '--add-label', next, ...remove.flatMap(name => ['--remove-label', name])]);
    };
    const comment = (number: number, body: string) => gh(['issue', 'comment', String(number), '--body', body]);
    const unblockUnclaimed = async () => {
      const pages = await api<(Pick<Issue, 'number' | 'labels'> & { body: string | null; pull_request?: unknown })[][]>(
        `repos/${config.repo}/issues?state=open&labels=status%3Ablocked&per_page=100`, '--paginate', '--slurp');
      const managed = new Set(state.tasks.filter(task => task.phase !== 'done').map(task => task.issue));
      const closed = new Map<number, boolean>();
      const marker = '<!-- agent-runner-dependencies-closed -->';
      for (const candidate of pages.flat()) {
        if (candidate.pull_request || !candidate.body || managed.has(candidate.number) || !isDependencyBlocked(candidate)) continue;
        const deps = dependencies(candidate.body);
        if (!deps.length) continue;
        try {
          for (const number of deps) {
            if (!closed.has(number)) closed.set(number, (await issue(number)).state === 'CLOSED');
            if (!closed.get(number)) break;
          }
          if (!deps.every(number => closed.get(number))) continue;
          const fresh = await issue(candidate.number);
          if (fresh.state !== 'OPEN' || fresh.body !== candidate.body ||
              !isDependencyBlocked(fresh) || (await claimsOf(fresh)).length) continue;
          if (hasLabel(fresh, 'owner-task')) {
            const ownerMarker = ownerDependenciesMarker(deps);
            if (!await hasMarker(fresh, ownerMarker))
              await comment(fresh.number, `${ownerMarker}\n依存先（${deps.map(n => `#${n}`).join('、')}）がすべて閉じました。所有者の作業として確認してください。`);
            continue;
          }
          // Leave a notice before editing labels so retries after a failed edit reuse it.
          if (!await hasMarker(fresh, marker))
            await comment(fresh.number, `${marker}\n依存先（${deps.map(n => `#${n}`).join('、')}）がすべて閉じたため、管理プログラムがこの Issue を status:ready に変更します。`);
          await gh(['issue', 'edit', String(fresh.number), '--add-label', 'status:ready', '--remove-label', 'status:blocked']);
          log(`#${fresh.number} 依存完了のため status:ready に変更しました`);
        } catch (error) {
          log(`#${candidate.number} の依存による保留解除を保留: ${String(error)}`);
        }
      }
    };
    const stopTask = async (task: Task, message: string) => {
      task.phase = 'blocked';
      task.error = message;
      await save();
      await comment(task.issue, `管理プログラムが保留しました: ${message}\nブランチ: ${task.branch}\nworktree: ${task.worktree}\n再開するには原因を解消し、status:ready に戻してください。`);
      await status(task.issue, 'status:blocked');
    };
    const prepare = async (task: Task) => {
      // Idempotent recovery after a crash between worktree creation and state save.
      const trees = (await command('git', ['worktree', 'list', '--porcelain'], { cwd: root })).split('\n\n');
      if (trees.some(tree => tree.includes(`worktree ${task.worktree}\n`) && tree.includes(`branch refs/heads/${task.branch}`))) return;
      await command('git', ['fetch', 'origin', config.base], { cwd: root, signal: abort.signal });
      await command('git', ['worktree', 'add', '-b', task.branch, task.worktree, `origin/${config.base}`], { cwd: root, signal: abort.signal });
    };
    /** Returns 'limited' when the selected CLI is waiting for its quota, so other tasks may run. */
    const run = async (task: Task, item: Issue, pr?: PullRequest): Promise<'limited' | undefined> => {
      const { agent, args } = workerFor(item);
      if (limited(agent)) { log(`#${task.issue} ${agent} は${holdReason(agent)}見送り中（${new Date(limited(agent)!.until).toISOString()} まで）`); return 'limited'; }
      if (task.attempts >= config.maxAttempts) { await stopTask(task, `実行回数の上限 ${config.maxAttempts} 回に到達`); return; }
      if ((task.totalAttempts ?? task.attempts) >= config.maxTotalAttempts) { await stopTask(task, `合計実行回数の上限 ${config.maxTotalAttempts} 回に到達`); return; }
      if (state.runs >= config.maxRunsPerDay) { log('Daily run limit reached; waiting.'); return; }
      await prepare(task);
      const remoteHead = async () => (await git(['ls-remote', '--heads', 'origin', `refs/heads/${task.branch}`])).trim().split(/\s+/)[0] || undefined;
      let before: string | undefined;
      try { before = await remoteHead() ?? (await git(['rev-parse', `origin/${config.base}`])).trim(); }
      catch (error) { log(`Could not record remote head: ${String(error)}`); }
      const launch: NonNullable<Task['launches']>[number] = { agent, args, startedAt: Date.now(), counted: true };
      (task.launches ??= []).push(launch);
      task.totalAttempts = (task.totalAttempts ?? task.attempts) + 1;
      task.attempts++;
      state.runs++;
      task.phase = 'working';
      await save();
      const logfile = join(stateDir, `${task.issue}-${launch.startedAt}.log`);
      const prompt = workerPrompt({ task, item, repo: config.repo, root, base: config.base, pr });
      await writeFile(logfile, `agent-runner launch: ${JSON.stringify(launch)}\n`, { mode: 0o600 });
      log(`Running ${agent} ${JSON.stringify(args)} for #${task.issue}, attempt ${task.attempts}; log=${logfile}`);
      const progress = await followProgress(logfile, message => log(`#${task.issue} ${message}`));
      let refunded = false;
      try {
        await command(agent, args,
        { onSpawn: pid => { launch.pid = pid; save().catch(error => log(`状態の保存に失敗: ${String(error)}`)); }, cwd: task.worktree, timeoutMs: config.timeoutSeconds * 1000, signal: abort.signal, log: logfile, input: agentInput(agent, prompt) });
        delete task.error;
      } catch (error) {
        task.error = String(error);
        log(task.error);
        if (await recordLimit(agent, logfile, error)) {
          refunded = true;
          task.attempts--;
          task.totalAttempts!--;
          state.runs--;
          launch.counted = false;
          launch.limited = true;
        } else if ((error instanceof CommandError && error.exitCode === 2) ||
            ['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          // Invalid invocation / missing executable is infrastructure failure, not work.
          task.attempts--;
          task.totalAttempts!--;
          state.runs--;
          launch.counted = false;
          await save();
          throw new AgentLaunchError(`AI CLI could not start. Fix the configuration and restart.\n${task.error}`);
        } else if (error instanceof CommandError && error.exitCode !== null && await failedBeforeWork(logfile)) {
          // Not work either: refund, then hold this CLI instead of stopping the runner.
          refunded = true;
          task.attempts--;
          task.totalAttempts!--;
          state.runs--;
          launch.counted = false;
          await holdAfterFailure(agent, task.error);
        }
      } finally { launch.finishedAt = Date.now(); await progress.close(); await save(); }
      if (before && !refunded) { // A refunded launch did no work.
        try {
          const after = await remoteHead();
          if (after && after !== before) {
            await git(['fetch', 'origin', after]);
            await git(['merge-base', '--is-ancestor', before, after]);
            task.attempts--;
            launch.counted = false;
            log(`#${task.issue} pushed a new commit; attempt refunded`);
          }
        } catch (error) { log(`Could not verify pushed progress: ${String(error)}`); }
      }
      // CLI exit is not evidence of completion. Reconcile with GitHub next tick.
      await save();
    };

    /** Returns true when the checkout was fast-forwarded and this process must exit for a restart. */
    const selfUpdate = async (): Promise<boolean> => {
      const blocked: string[] = [];
      if (!config.selfUpdate) blocked.push('設定 selfUpdate が false');
      if (!process.env[SUPERVISED_ENV]) blocked.push('npm run agents（監視プロセス）を通さずに起動している');
      const holder = JSON.parse(await readFile(lockPath, 'utf8').catch(() => '{}')) as { pid?: number };
      if (holder.pid !== process.pid) blocked.push(`ロックの持ち主が自分ではない（pid ${holder.pid ?? '不明'}）`);
      const running = runningClis(state);
      if (running.length) blocked.push(`CLI が実行中: ${running.join('、')}`);
      blocked.push(...await checkoutBlockers(git, config.base));
      if (!blocked.length) {
        try {
          await git(['merge', '--ff-only', `origin/${config.base}`]);
          // Once HEAD moved, the code on disk is no longer what runs: restart even if origin moved again meanwhile.
          const now = await codeAt('HEAD');
          if (now.every((hash, index) => hash === startupCode[index])) blocked.push('fast-forward 後も checkout のコードが変わらない');
          else {
            state.selfUpdate = { at: Date.now(), from: startupCode, to: now };
            delete state.codeWarning;
            await save();
            log(`管理プログラムのコードを origin/${config.base} に進めました。新しいコードで起動し直すため終了します`);
            return true;
          }
        } catch (error) { blocked.push(`fast-forward に失敗: ${String(error).split('\n')[0]}`); }
      }
      state.selfUpdate = { at: Date.now(), base: config.base, blocked };
      state.codeWarning = codeWarning(config.base, blocked);
      log(`管理プログラムのコードが origin/${config.base} で更新されたが、入れ替えを見送ります: ${blocked.join('、')}` +
        `。復旧手順: ${formatSteps(recoverySteps(config.base, blocked).steps)}`);
      return false;
    };
    const tick = async () => {
      collaborators.clear();
      baseBlocked = undefined;
      await command('git', ['fetch', 'origin', config.base], { cwd: root, signal: abort.signal });
      const baseCode = await codeAt(`origin/${config.base}`);
      if (startupCode.some ( (hash, index) => hash !== baseCode[index])) {
        if (await selfUpdate()) { restart = true; return; }
      } else { delete state.codeWarning; delete state.selfUpdate; }
      await save();
      const day = new Date().toISOString().slice(0, 10);
      if (day !== state.day) { state.day = day; state.runs = 0; await save(); }
      await unblockUnclaimed();
      if (config.autoMerge) {
        try {
          const baseSha = (await git(['rev-parse', `origin/${config.base}`])).trim();
          baseBlocked = await baseBlock(await baseRuns(), baseSha);
        } catch (error) {
          baseBlocked = {};
          log(`${config.base} の push CI の復旧状況を確認できません。自動マージ停止: ${String(error)}`);
        }
      }
      if (await runManager(false)) return;
      for (const task of state.tasks) {
        if (task.phase === 'done') {
          if (task.cleaned) continue;
          try {
            if (await cleanupMerged(task, root, stateDir, config.repo, config.base, undefined, reason => log(`#${task.issue} 片付けを保留: ${reason}`))) {
              task.cleaned = true;
              await save();
            }
          } catch (error) { log(`#${task.issue} 片付けを保留: ${String(error)}`); }
          continue;
        }
        const item = await issue(task.issue);
        if (item.state === 'CLOSED') { log(`#${task.issue} 完了（Issue はクローズ済み）`); task.phase = 'done'; await save(); continue; }
        if (task.phase !== 'claiming' && (await claimsOf(item))[0] !== task.claim) {
          log(`#${task.issue}: claim no longer owned; leaving the task untouched.`);
          task.phase = 'done';
          await save();
          continue;
        }
        if (hasLabel(item, 'owner-task')) {
          const marker = '<!-- agent-runner-owner-task-held -->';
          task.phase = 'blocked';
          task.error = 'owner-task は所有者の作業のため worker を起動しません。所有者が対応してください。';
          await save();
          if (!await hasMarker(item, marker))
            await comment(task.issue, `${marker}\n管理プログラムが保留しました: ${task.error}\nブランチ: ${task.branch}\nworktree: ${task.worktree}\nworker が担当すべき場合は owner-task を外し、status:ready に戻してください。`);
          if (!hasLabel(item, 'status:blocked')) await status(task.issue, 'status:blocked');
          continue;
        }
        if (hasLabel(item, 'status:paused')) {
          const marker = '<!-- agent-runner-paused-notice -->';
          log(`#${task.issue} status:paused: 人がラベルを外すまで再開しません`);
          if (!await hasMarker(item, marker))
            await comment(task.issue, `${marker}\n管理プログラムは、人が status:paused を外すまでこの Issue を再開しません。`);
          continue;
        }
        // Only worker-originated waits are automatic. Runner-originated stops (phase
        // blocked) require explicit intervention even if old dependencies are closed.
        if (task.phase === 'working' && isWorkerDependencyBlocked(item)) {
          const deps = dependencies(item.body);
          const resolved = (await Promise.all(deps.map(number => issue(number))))
            .every(dep => dep.state === 'CLOSED' && !hasLabel(dep, 'needs-approval'));
          const pulls = resolved ? await prs(task) : [];
          if (resolved && !pulls.some(pr => pr.state === 'OPEN' && hasLabel(pr, 'needs-approval'))) {
            await status(task.issue, 'status:ready');
            task.attempts = 0;
            await save();
            await status(task.issue, 'status:in-progress');
            item.labels = item.labels.filter(l => !l.name.startsWith('status:'));
            item.labels.push({ name: 'status:in-progress' });
          }
        }
        if (task.phase === 'blocked') {
          if (!hasLabel(item, 'status:ready') || hasLabel(item, 'needs-approval')) { log(`#${task.issue} 保留中（再開指示待ち）`); continue; }
          task.attempts = 0;
          task.totalAttempts = 0;
          task.phase = 'working';
          await status(task.issue, 'status:in-progress');
          await save();
        }
        if (['needs-approval', 'status:blocked', 'status:paused'].some(label => hasLabel(item, label))) { log(`#${task.issue} 承認・保留解除待ち`); continue; }
        if (task.phase === 'claiming') {
          const claims = await claimsOf(item);
          if (claims[0] !== task.claim) {
            // On uncertain/crashed claim publication, never publish a second claim.
            await comment(task.issue, `claim-cancelled: ${task.claim}\n着手権を確認できないため停止しました。`);
            task.phase = 'done';
            await save();
            continue;
          }
          await status(task.issue, 'status:in-progress');
          task.phase = 'working';
          await save();
        }
        const pulls = await prs(task);
        if (pulls.some(pr => pr.state === 'MERGED')) {
          // Closes may be absent/malformed; don't silently leave the issue ready.
          await stopTask(task, 'PRはマージ済みですがIssueが開いています。完了条件と関連付けを確認してください。');
          continue;
        }
        const pr = pulls.find(pr => pr.state === 'OPEN');
        if (pr) {
          if (hasLabel(pr, 'needs-approval')) { log(`#${task.issue} PR #${pr.number} 承認待ち`); continue; }
          const runs = await ciRuns(pr);
          if (!pr.isDraft && !runs.some(run => run.headSha === pr.headRefOid && run.event === 'pull_request')) {
            if (task.missingPrCi?.headSha !== pr.headRefOid) {
              task.missingPrCi = { headSha: pr.headRefOid, since: Date.now() };
              await save();
            }
            if (Date.now() - task.missingPrCi.since >= 15 * 60_000) {
              const marker = `<!-- agent-runner-missing-pr-ci:${pr.number}:${pr.headRefOid} -->`;
              const reason = `PR #${pr.number} head ${pr.headRefOid} に pull_request の CI が観測開始から15分以上登録されていません。workflow_dispatch の成功はマージ条件を満たしません。登録されない原因は未確認です。担当 worker または所有者は Actions を確認し、必要なら PR を閉じて開き直して pull_request の CI を起動し、tools/wait-pr-ci.sh ${pr.number} で確認してください。`;
              log(`#${task.issue} ${reason}`);
              if (!await hasMarker(item, marker)) await comment(task.issue, `${marker}\n${reason}`);
            }
          } else if (task.missingPrCi) {
            delete task.missingPrCi;
            await save();
          }
          if (config.autoMerge && baseBlocked && baseBlocked.repairIssue !== item.number) { log(`#${task.issue} PR #${pr.number} ${config.base} の CI 失敗のためマージ待ち`); continue; }
          if (config.autoMerge && canMerge(item, pr, config.base, runs)) {
            // Recheck immediately; gh's SHA guard rejects head updates during merge.
            const freshIssue = await issue(task.issue);
            const fresh = (await prs(task)).find(p => p.number === pr.number);
            if (fresh && canMerge(freshIssue, fresh, config.base, await ciRuns(fresh)) && await baseSafety(fresh, freshIssue)) {
              await gh(['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', fresh.headRefOid]);
              log(`Merged #${pr.number} for issue #${task.issue}`);
            }
            continue;
          }
          if (!pr.isDraft && !checksFailed(pr) && pr.mergeStateStatus !== 'DIRTY' && pr.reviewDecision !== 'CHANGES_REQUESTED') {
            const checks = latestChecks(pr.statusCheckRollup);
            const passed = checks.filter(checkSucceeded).length;
            log(`#${task.issue} PR #${pr.number} CI・マージ待ち（チェック成功 ${passed}/${checks.length}、状態 ${pr.mergeStateStatus}、自動マージ ${config.autoMerge ? '有効' : '無効'}）`);
            if (task.phase !== 'review') { await status(task.issue, 'status:in-review'); task.phase = 'review'; await save(); }
            continue;
          }
        } else if (pulls.length) {
          await stopTask(task, 'PRがマージされずに閉じられました');
          continue;
        }
        if (await run(task, item, pr) === 'limited') continue;
        return; // At most one worker per tick.
      }
      // PM has its own budget; it may run even when worker runs are exhausted.
      if (state.runs >= config.maxRunsPerDay) { log(`日次起動上限 ${state.runs}/${config.maxRunsPerDay}。UTC の日付更新待ち`); return; }
      for (const candidate of await ready()) {
        if (state.tasks.some(task => task.issue === candidate.number) || !await eligible(candidate)) continue;
        // Do not claim work its CLI cannot start; claims would pile up during a quota wait.
        if (limited(workerFor(candidate).agent)) continue;
        const id = randomUUID();
        const task: Task = { issue: candidate.number, branch: `${candidate.number}-agent-${id.slice(0, 8)}`,
          worktree: join(stateDir, 'worktrees', String(candidate.number)), claim: `${config.agent}-${id}`, attempts: 0, phase: 'claiming' };
        state.tasks.push(task);
        await save(); // Persist before any remote mutation for crash recovery.
        await comment(task.issue, `claim: ${task.claim} (branch ${task.branch})`);
        log(`#${task.issue} 着手を予約しました。次の巡回で着手権を確認します`);
        // Reconcile claim ordering next tick before starting any implementation.
        return;
      }
      if (await runManager(true)) return;
      log('巡回完了。着手可能な作業がなければ待機します。');
    };

    log(`Started ${config.repo}: ${config.agent}, state=${statePath}`);
    do {
      log(`巡回開始（本日の AI 起動 ${state.runs}/${config.maxRunsPerDay}）`);
      try { await tick(); }
      catch (error) { if (!abort.signal.aborted) log(`巡回失敗（状態を維持）: ${String(error)}`); if (values.once || error instanceof AgentLaunchError) throw error; }
      if (restart || values.once || abort.signal.aborted) break;
      log(`次の巡回まで ${config.pollSeconds}秒待機`);
      await delay(config.pollSeconds * 1000, undefined, { signal: abort.signal }).catch(() => {});
    } while (!abort.signal.aborted);
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
  if (restart) process.exitCode = RESTART_EXIT_CODE;
}

function validateConfig(input: unknown): Config {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Config must be an object');
  const raw = input as Record<string, unknown>;
  const defaults = { agent: 'codex', base: 'main', pollSeconds: 60, timeoutSeconds: 3600, maxAttempts: 3, maxTotalAttempts: 10, maxRunsPerDay: 12, limitWaitSeconds: 3600, autoMerge: true, selfUpdate: true, agentArgs: [], workerOverrides: {} };
  const config = { ...defaults, ...raw } as unknown as Config;
  for (const key of Object.keys(raw)) if (![...Object.keys(defaults), 'repo', 'milestone', 'manager'].includes(key)) throw new Error(`Unknown config key: ${key}`);
  config.manager = managerConfig(raw.manager);
  if (!config.workerOverrides || typeof config.workerOverrides !== 'object' || Array.isArray(config.workerOverrides)) throw new Error('Invalid workerOverrides');
  for (const [label, override] of Object.entries(config.workerOverrides)) {
    if (!label || !override || typeof override !== 'object' || Array.isArray(override) || Object.keys(override).some(key => !['agent', 'agentArgs'].includes(key)) ||
      (override.agent !== undefined && !isAgent(override.agent)) ||
      (override.agentArgs !== undefined && (!Array.isArray(override.agentArgs) || !override.agentArgs.every(arg => typeof arg === 'string')))) throw new Error(`Invalid worker override: ${label}`);
  }
  if (typeof config.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(config.repo)) throw new Error('repo must be owner/repository');
  if (!isAgent(config.agent)) throw new Error('agent must be codex, claude, or agy');
  if (typeof config.base !== 'string' || !/^[\w][\w./-]*$/.test(config.base)) throw new Error('Invalid base branch');
  const milestone = raw.milestone;
  if (milestone !== undefined) {
    const list = typeof milestone === 'string' ? [milestone] : milestone;
    if (!Array.isArray(list) || !list.length || !list.every(item => typeof item === 'string' && item) || new Set(list).size !== list.length)
      throw new Error('milestone must be a non-empty string or a non-empty array of distinct non-empty strings');
    config.milestones = list as string[];
  }
  delete (config as { milestone?: unknown }).milestone;
  for (const key of ['pollSeconds', 'timeoutSeconds', 'maxAttempts', 'maxTotalAttempts', 'maxRunsPerDay', 'limitWaitSeconds'] as const) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`${key} must be a positive integer`);
  }
  if (typeof config.selfUpdate !== 'boolean') throw new Error('selfUpdate must be a boolean');
  if (typeof config.autoMerge !== 'boolean' || !Array.isArray(config.agentArgs) || !config.agentArgs.every(arg => typeof arg === 'string')) throw new Error('Invalid autoMerge or agentArgs');
  return config;
}

main().catch(error => { console.error(error); process.exitCode = 1; });
