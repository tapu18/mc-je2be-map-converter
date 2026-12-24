import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentInput, AgentLaunchError, failedBeforeWork, workerPrompt } from './agent.ts';
import type { Agent } from './agent.ts';
import { workerFor } from './config.ts';
import { waitsForCi, waitsForManualRun } from './policy.ts';
import type { Issue, PullRequest } from './policy.ts';
import { command, CommandError } from './process.ts';
import { followProgress } from './progress.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Limits } from './limits.ts';
import type { Store, Task } from './state.ts';

export type Worker = ReturnType<typeof createWorker>;

/** Launches worker CLIs in their own worktrees, counts attempts and holds tasks that cannot continue. */
export function createWorker(context: Context, { ciRuns, comment, git, manualRuns, prs, status }: GitHub, { state, save }: Store, limits: Limits) {
  const { config, log, root, signal, stateDir } = context;
  const { holdAfterFailure, holdReason, limited, recordLimit } = limits;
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
    await command('git', ['fetch', 'origin', config.base], { cwd: root, signal });
    await command('git', ['worktree', 'add', '-b', task.branch, task.worktree, `origin/${config.base}`], { cwd: root, signal });
  };
  /**
   * Prepares the worktree, records the launch and starts the CLI. Resolves once it is started:
   * `finished` settles after the CLI exits and its result is recorded. 'limited' means the selected
   * CLI is waiting for its quota, so other tasks may run; undefined means nothing was started.
   */
  const start = async (task: Task, item: Issue, pr?: PullRequest): Promise<'limited' | { finished: Promise<void> } | undefined> => {
    const { agent, args } = workerFor(config, item);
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
    const day = state.day;
    task.phase = 'working';
    await save();
    const logfile = join(stateDir, `${task.issue}-${launch.startedAt}.log`);
    const prompt = workerPrompt({ task, item, repo: config.repo, root, base: config.base, pr });
    await writeFile(logfile, `agent-runner launch: ${JSON.stringify(launch)}\n`, { mode: 0o600 });
    log(`Running ${agent} ${JSON.stringify(args)} for #${task.issue}, attempt ${task.attempts}; log=${logfile}`);
    // Wrapped in an object: returning the promise itself would make the caller wait for the CLI.
    return { finished: execute(task, { agent, args, launch, logfile, prompt, before, day, remoteHead }) };
  };
  const execute = async (task: Task, { agent, args, launch, logfile, prompt, before, day, remoteHead }: {
    agent: Agent; args: string[]; launch: NonNullable<Task['launches']>[number]; logfile: string; prompt: string;
    before: string | undefined; day: string; remoteHead: () => Promise<string | undefined>;
  }): Promise<void> => {
    const progress = await followProgress(logfile, message => log(`#${task.issue} ${message}`));
    let refunded = false;
    // The launch did no work: take it back from the task and from the day it was counted on.
    const refund = () => {
      refunded = true;
      task.attempts--;
      task.totalAttempts!--;
      if (state.day === day) state.runs--;
      launch.counted = false;
    };
    try {
      await command(agent, args,
      { onSpawn: pid => { launch.pid = pid; save().catch(error => log(`状態の保存に失敗: ${String(error)}`)); }, cwd: task.worktree, timeoutMs: config.timeoutSeconds * 1000, signal, log: logfile, input: agentInput(agent, prompt) });
      delete task.error;
    } catch (error) {
      task.error = String(error);
      log(task.error);
      if (await recordLimit(agent, logfile, error)) {
        refund();
        launch.limited = true;
      } else if ((error instanceof CommandError && error.exitCode === 2) ||
          ['ENOENT', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        // Invalid invocation / missing executable is infrastructure failure, not work.
        refund();
        await save();
        throw new AgentLaunchError(`AI CLI could not start. Fix the configuration and restart.\n${task.error}`);
      } else if (error instanceof CommandError && error.exitCode !== null && await failedBeforeWork(logfile)) {
        // Not work either: refund, then hold this CLI instead of stopping the runner.
        refund();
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
    // Workers exit instead of waiting for CI (#1345). One that only reran failed jobs, or started
    // a manual run for its draft (#1394), pushed nothing, but it made progress too. maxTotalAttempts
    // still bounds endless reruns.
    if (!refunded && launch.counted) {
      try {
        const pr = (await prs(task)).find(pr => pr.state === 'OPEN');
        if (pr && (waitsForCi(pr, await ciRuns(pr)) || (pr.isDraft && waitsForManualRun(pr, await manualRuns(pr))))) {
          task.attempts--;
          launch.counted = false;
          log(`#${task.issue} exited while CI is running; attempt refunded`);
        }
      } catch (error) { log(`Could not check the CI wait: ${String(error)}`); }
    }
    // CLI exit is not evidence of completion. Reconcile with GitHub next tick.
    await save();
  };
  return { start, stopTask };
}
