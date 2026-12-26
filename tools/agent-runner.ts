import { randomUUID } from 'node:crypto';
import { mkdir, open, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentLaunchError } from './agent-runner/agent.ts';
import { createBaseCi } from './agent-runner/base-ci.ts';
import { createFullCi } from './agent-runner/full-ci.ts';
import { createFullQueue } from './agent-runner/full-queue.ts';
import { createConverterOs } from './agent-runner/converter-os.ts';
import { cleanupMerged } from './agent-runner/cleanup.ts';
import { loadConfig, workerFor } from './agent-runner/config.ts';
import type { Context } from './agent-runner/context.ts';
import { createGitHub } from './agent-runner/github.ts';
import type { GitHub } from './agent-runner/github.ts';
import { dryRun, printReport } from './agent-runner/inspect.ts';
import { createLimits } from './agent-runner/limits.ts';
import { createManagerRun } from './agent-runner/manager-run.ts';
import { dependencies, hasLabel, isWorkerDependencyBlocked } from './agent-runner/policy.ts';
import { WorkerPool } from './agent-runner/pool.ts';
import { command } from './agent-runner/process.ts';
import { createQuarantine } from './agent-runner/quarantine.ts';
import { createReview } from './agent-runner/review.ts';
import { RESTART_EXIT_CODE } from './agent-runner/self-update.ts';
import { codeAt, createSelfUpdate } from './agent-runner/self-update-run.ts';
import { openStore } from './agent-runner/state.ts';
import type { Store, Task } from './agent-runner/state.ts';
import { unblockUnclaimed } from './agent-runner/unblock.ts';
import { createWorker } from './agent-runner/worker.ts';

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
  const config = await loadConfig(resolve(values.config!));
  const { signal } = abort;
  const root = (await command('git', ['rev-parse', '--show-toplevel'], { cwd: process.cwd() })).trim();
  const startupCode = await codeAt('HEAD', { root, signal });
  const actualRepo = JSON.parse(await command('gh', ['repo', 'view', '--json', 'nameWithOwner'], { cwd: root, signal })) as { nameWithOwner: string };
  if (actualRepo.nameWithOwner.toLowerCase() !== config.repo.toLowerCase()) throw new Error('Config repo does not match the repository selected by gh in this checkout');
  const common = resolve(root, (await command('git', ['rev-parse', '--git-common-dir'], { cwd: root })).trim());
  const stateDir = join(common, 'agent-runner');
  const context: Context = { config, root, stateDir, signal, log };
  const github = createGitHub(context);
  if (values.report) return printReport(context, github);
  if (values['dry-run']) return dryRun(context, github);

  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = join(stateDir, 'lock');
  // Do not steal stale locks automatically: a crashed manager may have left a worker alive.
  const lock = await open(lockPath, 'wx', 0o600).catch(() => {
    throw new Error(`Runner lock exists: ${lockPath}. Check for surviving workers before removing it (see docs/agent-runner.md).`);
  });
  let restart = false;
  // A CLI that cannot start stops the other workers and the loop through the shared signal.
  const pool = new WorkerPool(config.maxParallel, log, () => abort.abort());
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
    const store = await openStore(stateDir, config.repo);
    const { state } = store;
    state.startupCode = startupCode;
    delete state.codeWarning;
    const tick = createTick(context, github, store, startupCode, lockPath, pool);
    log(`Started ${config.repo}: ${config.agent}, state=${store.statePath}`);
    do {
      log(`巡回開始（本日の AI 起動 ${state.runs}/${config.maxRunsPerDay}${config.maxParallel > 1 ? `、実行中の worker ${pool.busy}/${config.maxParallel}` : ''}）`);
      try { restart = await tick(); }
      catch (error) { if (!abort.signal.aborted) log(`巡回失敗（状態を維持）: ${String(error)}`); if (values.once || error instanceof AgentLaunchError) throw error; }
      if (restart || values.once || abort.signal.aborted) break;
      log(`次の巡回まで ${config.pollSeconds}秒待機`);
      await delay(config.pollSeconds * 1000, undefined, { signal }).catch(() => {});
    } while (!abort.signal.aborted);
  } catch (error) {
    abort.abort(); // Stop the remaining workers before releasing the lock.
    throw pool.error ?? error;
  } finally {
    await pool.drain(); // --once waits for its workers; after an abort they are being killed.
    await lock.close();
    await unlink(lockPath);
  }
  if (pool.error) throw pool.error;
  if (restart) process.exitCode = RESTART_EXIT_CODE;
}

/** Returns one poll. It resolves to true when this process must exit so the supervisor starts the new code. */
function createTick(context: Context, github: GitHub, store: Store, startupCode: string[], lockPath: string, pool: WorkerPool) {
  const { config, root, stateDir, signal, log } = context;
  const { claimsOf, comment, eligible, hasMarker, issue, prs, ready, status } = github;
  const { state, save } = store;
  const limits = createLimits(context, store);
  const { limited } = limits;
  const baseCi = createBaseCi(context, github, store);
  const fullCi = createFullCi(context, github, store);
  const converterOs = createConverterOs(context, github, store);
  const fullQueue = createFullQueue(context, github, store, baseCi);
  const quarantine = createQuarantine(context, github, store, baseCi);
  const worker = createWorker(context, github, store, limits);
  const review = createReview(context, github, store, baseCi, worker);
  const runManager = createManagerRun(context, github, store, limits);
  const selfUpdate = createSelfUpdate(context, github, store, startupCode, lockPath);
  return async (): Promise<boolean> => {
    github.forgetCollaborators();
    baseCi.reset();
    // Why this poll must not start or claim work, so that the running workers drain.
    let hold: string | undefined;
    await command('git', ['fetch', 'origin', config.base], { cwd: root, signal });
    const baseCode = await codeAt(`origin/${config.base}`, context);
    if (startupCode.some ( (hash, index) => hash !== baseCode[index])) {
      const update = await selfUpdate(pool.busy);
      if (update === 'restart') return true;
      if (update === 'waiting' && pool.busy) hold = '管理プログラムの入れ替え待ち';
    } else { delete state.codeWarning; delete state.selfUpdate; }
    await save();
    const day = new Date().toISOString().slice(0, 10);
    if (day !== state.day) { state.day = day; state.runs = 0; await save(); }
    await unblockUnclaimed(context, github, state);
    if (config.autoMerge) { await baseCi.refresh(); await fullCi.refresh(); await converterOs.refresh(); await quarantine.refresh(); }
    await fullQueue.refresh();
    const manager = await runManager(false, pool.busy);
    if (manager === 'waiting') hold ??= 'PM の起動待ち';
    else if (manager) return false;
    let waiting = false;
    for (const task of state.tasks) {
      if (pool.has(task.issue)) continue; // Its worker owns the branch, worktree and labels until it finishes.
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
      const { launch, pr } = await review(task, item);
      if (!launch) continue;
      if (hold || pool.free < 1) { log(`#${task.issue} worker の起動待ち（${hold ?? `実行中 ${pool.busy}/${config.maxParallel}`}）`); waiting = true; continue; }
      const started = await worker.start(task, item, pr);
      if (started === 'limited') continue;
      if (config.maxParallel === 1) {
        if (started) await started.finished;
        return false; // At most one worker per tick.
      }
      if (started) pool.add(task.issue, started.finished);
    }
    if (hold || waiting || pool.free < 1) return false;
    // PM has its own budget; it may run even when worker runs are exhausted.
    if (state.runs >= config.maxRunsPerDay) { log(`日次起動上限 ${state.runs}/${config.maxRunsPerDay}。UTC の日付更新待ち`); return false; }
    let claimed = false;
    let slots = Math.min(pool.free, config.maxRunsPerDay - state.runs);
    for (const candidate of await ready()) {
      if (state.tasks.some(task => task.issue === candidate.number) || !await eligible(candidate)) continue;
      // Do not claim work its CLI cannot start; claims would pile up during a quota wait.
      if (limited(workerFor(config, candidate).agent)) continue;
      const id = randomUUID();
      const task: Task = { issue: candidate.number, branch: `${candidate.number}-agent-${id.slice(0, 8)}`,
        worktree: join(stateDir, 'worktrees', String(candidate.number)), claim: `${config.agent}-${id}`, attempts: 0, phase: 'claiming' };
      state.tasks.push(task);
      await save(); // Persist before any remote mutation for crash recovery.
      await comment(task.issue, `claim: ${task.claim} (branch ${task.branch})`);
      log(`#${task.issue} 着手を予約しました。次の巡回で着手権を確認します`);
      // Reconcile claim ordering next tick before starting any implementation.
      claimed = true;
      if (--slots < 1) break;
    }
    if (claimed || pool.busy) return false;
    if (await runManager(true)) return false;
    log('巡回完了。着手可能な作業がなければ待機します。');
    return false;
  };
}

main().catch(error => { console.error(error); process.exitCode = 1; });
