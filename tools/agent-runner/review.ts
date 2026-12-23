import { checkSucceeded, latestChecks } from './checks.ts';
import { canMerge, checksFailed, hasLabel, headRun, needsWorkerNow, waitsForCi } from './policy.ts';
import type { Issue, PullRequest } from './policy.ts';
import type { BaseCi } from './base-ci.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Store, Task } from './state.ts';
import type { Worker } from './worker.ts';

const missingTooLong = (task: Task) => Date.now() - (task.missingPrCi?.since ?? Date.now()) >= 15 * 60_000;

/**
 * Returns a function that moves a task's PR forward: waits for CI or approval, merges, or holds the task.
 * `launch` is true when the task still needs a worker, with the open PR to hand over if there is one.
 */
export function createReview({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { save }: Pick<Store, 'save'>, baseCi: BaseCi, { stopTask }: Pick<Worker, 'stopTask'>) {
  const { ciRuns, comment, gh, hasMarker, issue, prs, status } = github;
  return async (task: Task, item: Issue): Promise<{ launch: boolean; pr?: PullRequest | undefined }> => {
    const pulls = await prs(task);
    if (pulls.some(pr => pr.state === 'MERGED')) {
      // Closes may be absent/malformed; don't silently leave the issue ready.
      await stopTask(task, 'PRはマージ済みですがIssueが開いています。完了条件と関連付けを確認してください。');
      return { launch: false };
    }
    const pr = pulls.find(pr => pr.state === 'OPEN');
    if (pr) {
      if (hasLabel(pr, 'needs-approval')) { log(`#${task.issue} PR #${pr.number} 承認待ち`); return { launch: false }; }
      const runs = await ciRuns(pr);
      const unregistered = !headRun(pr, runs);
      if (unregistered) {
        if (task.missingPrCi?.headSha !== pr.headRefOid) {
          task.missingPrCi = { headSha: pr.headRefOid, since: Date.now() };
          await save();
        }
        if (!pr.isDraft && missingTooLong(task)) {
          const marker = `<!-- agent-runner-missing-pr-ci:${pr.number}:${pr.headRefOid} -->`;
          const reason = `PR #${pr.number} head ${pr.headRefOid} に pull_request の CI が観測開始から15分以上登録されていません。workflow_dispatch の成功はマージ条件を満たしません。登録されない原因は未確認です。担当 worker または所有者は Actions を確認し、必要なら PR を閉じて開き直して pull_request の CI を起動し、tools/wait-pr-ci.sh ${pr.number} で確認してください。`;
          log(`#${task.issue} ${reason}`);
          if (!await hasMarker(item, marker)) await comment(task.issue, `${marker}\n${reason}`);
        }
      } else if (task.missingPrCi) {
        delete task.missingPrCi;
        await save();
      }
      if (config.autoMerge && baseCi.blocks(item.number)) { log(`#${task.issue} PR #${pr.number} ${config.base} の CI 失敗のためマージ待ち`); return { launch: false }; }
      if (config.autoMerge && canMerge(item, pr, config.base, runs)) {
        // Recheck immediately; gh's SHA guard rejects head updates during merge.
        const freshIssue = await issue(task.issue);
        const fresh = (await prs(task)).find(p => p.number === pr.number);
        if (fresh && canMerge(freshIssue, fresh, config.base, await ciRuns(fresh)) && await baseCi.baseSafety(fresh, freshIssue)) {
          await gh(['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', fresh.headRefOid]);
          log(`Merged #${pr.number} for issue #${task.issue}`);
        }
        return { launch: false };
      }
      const ciRunning = waitsForCi(pr, runs);
      // A draft has work left, but its worker may have exited to wait for CI. Launch it again only once
      // the result is there, or when CI never registers (a run takes a moment to appear after a push).
      if (pr.isDraft && (ciRunning || (unregistered && !needsWorkerNow(pr) && !missingTooLong(task)))) {
        log(`#${task.issue} PR #${pr.number} draft の CI 待ち（${ciRunning ? '実行中' : '登録待ち'}）。完了後に worker を起動します`);
        return { launch: false };
      }
      if (!pr.isDraft && !needsWorkerNow(pr) && (ciRunning || !checksFailed(pr))) {
        const checks = latestChecks(pr.statusCheckRollup);
        const passed = checks.filter(checkSucceeded).length;
        log(`#${task.issue} PR #${pr.number} CI・マージ待ち（チェック成功 ${passed}/${checks.length}、状態 ${pr.mergeStateStatus}、自動マージ ${config.autoMerge ? '有効' : '無効'}）`);
        if (task.phase !== 'review') { await status(task.issue, 'status:in-review'); task.phase = 'review'; await save(); }
        return { launch: false };
      }
    } else if (pulls.length) {
      await stopTask(task, 'PRがマージされずに閉じられました');
      return { launch: false };
    }
    return { launch: true, pr };
  };
}
