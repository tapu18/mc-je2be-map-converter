// Self-update: when the runner's own code changed on origin/<base>, fast-forward the
// checkout and exit with RESTART_EXIT_CODE so the supervisor starts the new code.

/** Exit code that asks the supervisor (tools/agent-runner/supervisor.ts) to start the runner again. */
export const RESTART_EXIT_CODE = 75;
/** Set by the supervisor. Without it nobody would restart the runner after it exits. */
export const SUPERVISED_ENV = 'JE2BE_AGENT_RUNNER_SUPERVISED';

interface Launch { startedAt: number; finishedAt?: number; pid?: number }
export interface RunState {
  tasks: { issue: number; launches?: Launch[] }[];
  manager?: { lastStartedAt: number; lastFinishedAt?: number; pid?: number };
}

/** Whether a process group exists. EPERM means it exists but belongs to someone else. */
export function groupAlive(pid: number): boolean {
  try { process.kill(-pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * CLI runs recorded as started but not finished whose process group still exists.
 * A run without a recorded pid predates pid recording; it is treated as running.
 */
export function runningClis(state: RunState, alive: (pid: number) => boolean = groupAlive): string[] {
  const running: string[] = [];
  const open = (start: number, finish: number | undefined) => finish === undefined || finish < start;
  for (const task of state.tasks) {
    for (const launch of task.launches ?? []) {
      if (!open(launch.startedAt, launch.finishedAt)) continue;
      if (launch.pid === undefined || alive(launch.pid))
        running.push(`#${task.issue} の worker（${new Date(launch.startedAt).toISOString()} 起動${launch.pid === undefined ? '、pid 記録なし' : `、pid ${launch.pid}`}）`);
    }
  }
  const manager = state.manager;
  if (manager && open(manager.lastStartedAt, manager.lastFinishedAt) && (manager.pid === undefined || alive(manager.pid)))
    running.push(`PM（${new Date(manager.lastStartedAt).toISOString()} 起動${manager.pid === undefined ? '、pid 記録なし' : `、pid ${manager.pid}`}）`);
  return running;
}

type Git = (args: string[]) => Promise<string>;
const succeeds = async (git: Git, args: string[]) => git(args).then(() => true, () => false);

/** Reasons the checkout cannot be fast-forwarded safely to origin/<base>. */
export async function checkoutBlockers(git: Git, base: string): Promise<string[]> {
  const reasons: string[] = [];
  const branch = (await git(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')).trim();
  if (branch !== base) reasons.push(`checkout が ${base} ではなく ${branch || 'detached HEAD'} にいる`);
  // Untracked files are left to `merge --ff-only`, which refuses to overwrite them.
  if ((await git(['status', '--porcelain', '--untracked-files=no'])).trim()) reasons.push('checkout に未コミットの変更がある');
  if (!await succeeds(git, ['merge-base', '--is-ancestor', 'HEAD', `origin/${base}`])) reasons.push(`checkout の HEAD から origin/${base} へ fast-forward できない`);
  else if (!await succeeds(git, ['diff', '--quiet', 'HEAD', `origin/${base}`, '--', 'package-lock.json']))
    reasons.push('package-lock.json が変わっている（npm ci が要る）');
  return reasons;
}

export interface Recovery {
  /** Commands and actions for the owner, in order. */
  steps: string[];
  /** False when every reason clears by itself (e.g. a running CLI finishes). */
  ownerAction: boolean;
}

/**
 * Concrete recovery steps for the reasons returned by checkoutBlockers and the runner's own checks.
 * The runner never runs npm install / npm ci itself (#614); it only tells the owner what to run.
 */
export function recoverySteps(base: string, reasons: string[]): Recovery {
  const has = (pattern: RegExp) => reasons.some(reason => pattern.test(reason));
  const steps: string[] = [];
  if (has(/ではなく .* にいる/)) steps.push(`root の checkout で \`git switch ${base}\` を実行する`);
  if (has(/未コミットの変更/)) steps.push('root の checkout で `git status` を確かめ、変更をコミットするか `git stash push -m <名前>` で退避する');
  if (has(/fast-forward できない|fast-forward に失敗/))
    steps.push(`root の checkout で \`git log --oneline origin/${base}..HEAD\` を確かめ、${base} にない commit を別ブランチへ移してから \`git reset --hard origin/${base}\` で揃える`);
  if (has(/ロックの持ち主/)) steps.push('`.git/agent-runner/lock` の PID を確かめ、別の管理プログラムが動いていれば止める');
  const lock = has(/package-lock\.json/);
  const restart = lock || has(/selfUpdate が false|監視プロセス/);
  if (restart) {
    steps.push(`管理プログラムを止める（Ctrl+C）。root の checkout で \`git pull --ff-only${lock ? ' && npm ci' : ''}\` を実行する`);
    steps.push('`npm run agents` で管理プログラムを起動し直す');
  } else if (steps.length) steps.push('解消すれば次の巡回で自動で入れ替わる（再起動は不要）');
  const ownerAction = steps.length > 0;
  if (has(/CLI が実行中/)) steps.push('実行中の CLI の終了を待つ（操作は不要）');
  return { steps, ownerAction };
}

/** Numbered steps on one line, for the terminal and the PM prompt. */
export function formatSteps(steps: string[]): string {
  return steps.map((step, index) => `${index + 1}. ${step}`).join(' ');
}

/** Appended to the PM prompt while the new code is not running. */
export function codeWarning(base: string, reasons: string[]): string {
  const steps = formatSteps(recoverySteps(base, reasons).steps);
  return `注意（管理プログラムから）: 管理プログラムのコードが origin/${base} で更新されたが、自動の入れ替えを見送った` +
    `（理由: ${reasons.join('、')}）。これは巡回を中止する指示ではない。巡回は通常どおり最後まで続け、` +
    `所有者への報告に「管理プログラムの再起動が必要（理由: ${reasons.join('、')}。復旧手順: ${steps}）」と含めること。` +
    '自動の npm install / npm ci は行わない。';
}
