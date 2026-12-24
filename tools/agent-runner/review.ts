import { actionsJob, checkSucceeded, latestChecks } from './checks.ts';
import { canMerge, checksFailed, failures, hasLabel, headRun, missingCiMaxRestarts, missingCiTooLong, needsWorkerNow, runnerNotAcquired, unacquiredRunnerMaxAttempt, waitsForCi, waitsForManualRun } from './policy.ts';
import type { Issue, JobDetails, PullRequest } from './policy.ts';
import type { BaseCi } from './base-ci.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Store, Task } from './state.ts';
import type { Worker } from './worker.ts';

/**
 * Returns a function that moves a task's PR forward: waits for CI or approval, merges, or holds the task.
 * `launch` is true when the task still needs a worker, with the open PR to hand over if there is one.
 */
export function createReview({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { save }: Pick<Store, 'save'>, baseCi: BaseCi, { stopTask }: Pick<Worker, 'stopTask'>) {
  const { api, ciRuns, comment, gh, hasMarker, issue, manualRuns, prs, status } = github;
  /**
   * When every failed check is a job GitHub never assigned a runner (#1245), rerun those jobs instead of
   * launching a worker whose only move is the same rerun. Returns false to hand the PR to a worker as before:
   * a failure that ran steps, an unreadable job, or a run that reached unacquiredRunnerMaxAttempt.
   */
  const rerunUnacquired = async (task: Task, pr: PullRequest): Promise<boolean> => {
    const runs = new Map<number, number>();
    try {
      for (const check of failures(pr)) {
        const id = actionsJob(check, config.repo);
        if (id === undefined) return false;
        const job = await api<JobDetails>(`repos/${config.repo}/actions/jobs/${id}`);
        if (!runnerNotAcquired(job, await api<{ message?: string }[]>(`repos/${config.repo}/check-runs/${id}/annotations`))) return false;
        runs.set(job.run_id, Math.max(runs.get(job.run_id) ?? 0, job.run_attempt));
      }
    } catch (error) {
      log(`#${task.issue} PR #${pr.number} 失敗したジョブを確認できません。worker に渡します: ${String(error)}`);
      return false;
    }
    if (!runs.size) return false;
    const requests: number[] = [];
    for (const [runId, attempt] of runs) {
      if (attempt >= unacquiredRunnerMaxAttempt) {
        log(`#${task.issue} PR #${pr.number} run ${runId} は試行 ${attempt} までランナーが割り当たりませんでした。worker に渡します`);
        return false;
      }
      const run = await api<{ status: string; run_attempt: number }>(`repos/${config.repo}/actions/runs/${runId}`);
      // A newer attempt already exists, or other jobs of the run still run; `rerun --failed` needs a completed run.
      if (run.run_attempt > attempt || run.status !== 'completed') continue;
      const previous = task.runnerReruns?.[runId];
      // The Actions API may report the old attempt for a while after a request; ask again only after 15 minutes.
      if (previous?.attempt === attempt && Date.now() - previous.at < 15 * 60_000) continue;
      requests.push(runId);
    }
    for (const runId of requests) {
      // Persist before invoking gh: a lost response can still mean the rerun was accepted.
      (task.runnerReruns ??= {})[runId] = { attempt: runs.get(runId)!, at: Date.now() };
      await save();
      try { await gh(['run', 'rerun', String(runId), '--failed']); }
      catch (error) {
        log(`#${task.issue} PR #${pr.number} run ${runId} の再実行を要求できません。worker に渡します: ${String(error)}`);
        return false;
      }
      log(`#${task.issue} PR #${pr.number} run ${runId} の試行 ${runs.get(runId)} はランナーが割り当たらず失敗。worker を起動せず失敗したジョブを再実行します`);
    }
    if (!requests.length) log(`#${task.issue} PR #${pr.number} ランナー未割り当てで失敗したジョブの再実行待ち`);
    return true;
  };
  /**
   * Starts the pull_request CI GitHub never registered for this head (#1291): merge the base into the branch
   * if it is behind, otherwise close and reopen the PR. An update that did not help is followed by a reopen.
   */
  const restartCi = async (task: Task, item: Issue, pr: PullRequest) => {
    const missing = task.missingPrCi!;
    const restarts = missing.restarts ??= [];
    let how: 'update' | 'reopen' = 'reopen';
    if (restarts.at(-1)?.how !== 'update') {
      const { behind_by } = await api<{ behind_by: number }>(`repos/${config.repo}/compare/${encodeURIComponent(pr.baseRefName)}...${pr.headRefOid}`);
      if (behind_by > 0) how = 'update';
    }
    // Persist before invoking gh: a lost response can still mean the request was accepted.
    restarts.push({ how, at: Date.now() });
    if (how === 'reopen') missing.reopening = true;
    await save();
    const action = how === 'update' ? `${pr.baseRefName} を取り込み（gh pr update-branch）` : 'PR を閉じて開き直し';
    try {
      if (how === 'update') await gh(['pr', 'update-branch', String(pr.number)]);
      else {
        await gh(['pr', 'close', String(pr.number)]);
        await gh(['pr', 'reopen', String(pr.number)]);
      }
    } catch (error) {
      log(`#${task.issue} PR #${pr.number} の CI を起こし直せません（${action}、${restarts.length}/${missingCiMaxRestarts} 回目）: ${String(error)}`);
      return;
    }
    const reason = `PR #${pr.number} head ${pr.headRefOid} に pull_request の CI が15分以上登録されないため、${action}、CI を起こし直しました（${restarts.length}/${missingCiMaxRestarts} 回目）。`;
    log(`#${task.issue} ${reason}`);
    const marker = `<!-- agent-runner-pr-ci-restart:${pr.number}:${pr.headRefOid} -->`;
    if (!await hasMarker(item, marker)) await comment(task.issue, `${marker}\n${reason}`);
  };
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
        const previous = task.missingPrCi;
        if (previous?.headSha !== pr.headRefOid) {
          const restarts = previous?.restarts?.at(-1)?.how === 'update' ? previous.restarts : undefined;
          task.missingPrCi = { headSha: pr.headRefOid, since: Date.now(), pr: pr.number, ...(restarts && { restarts }) };
          await save();
        } else if (previous.reopening || previous.pr === undefined) {
          previous.pr = pr.number;
          delete previous.reopening; // The PR is open again; a later close is someone's decision.
          await save();
        }
        // Conflicts and failed checks go to a worker below; its push starts the CI.
        const stuck = !pr.isDraft && !needsWorkerNow(pr) && !checksFailed(pr) && missingCiTooLong(task.missingPrCi);
        if (stuck && (task.missingPrCi!.restarts?.length ?? 0) < missingCiMaxRestarts) {
          // Either way of restarting tests the PR merged into the base, so a red base would only fail it.
          if (config.autoMerge && baseCi.blocks(item.number)) log(`#${task.issue} PR #${pr.number} の CI が未登録。${config.base} の CI の復旧後に起こし直します`);
          else await restartCi(task, item, pr);
        } else if (stuck) {
          const marker = `<!-- agent-runner-missing-pr-ci:${pr.number}:${pr.headRefOid} -->`;
          const reason = `PR #${pr.number} head ${pr.headRefOid} に pull_request の CI が15分以上登録されず、管理プログラムが${missingCiMaxRestarts}回起こし直しても復旧しません。workflow_dispatch の成功はマージ条件を満たしません。登録されない原因は未確認です。担当 worker または所有者は Actions を確認し、必要なら PR を閉じて開き直して pull_request の CI を起動し、tools/wait-pr-ci.sh ${pr.number} で確認してください。`;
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
      if (pr.isDraft && (ciRunning || (unregistered && !needsWorkerNow(pr) && !missingCiTooLong(task.missingPrCi)))) {
        log(`#${task.issue} PR #${pr.number} draft の CI 待ち（${ciRunning ? '実行中' : '登録待ち'}）。完了後に worker を起動します`);
        return { launch: false };
      }
      if (pr.isDraft && waitsForManualRun(pr, await manualRuns(pr))) {
        log(`#${task.issue} PR #${pr.number} draft の手動実行（workflow_dispatch）待ち。完了後に worker を起動します`);
        return { launch: false };
      }
      if (!pr.isDraft && !needsWorkerNow(pr) && (ciRunning || !checksFailed(pr))) {
        const checks = latestChecks(pr.statusCheckRollup);
        const passed = checks.filter(checkSucceeded).length;
        log(`#${task.issue} PR #${pr.number} CI・マージ待ち（チェック成功 ${passed}/${checks.length}、状態 ${pr.mergeStateStatus}、自動マージ ${config.autoMerge ? '有効' : '無効'}）`);
        if (task.phase !== 'review') { await status(task.issue, 'status:in-review'); task.phase = 'review'; await save(); }
        return { launch: false };
      }
      if (!pr.isDraft && !needsWorkerNow(pr) && checksFailed(pr) && await rerunUnacquired(task, pr)) return { launch: false };
    } else if (task.missingPrCi?.reopening && pulls.some(pr => pr.number === task.missingPrCi!.pr)) {
      // We closed it to restart its CI, but the reopen failed or was interrupted. Try once more.
      const { pr: number } = task.missingPrCi;
      delete task.missingPrCi.reopening;
      await save();
      try {
        await gh(['pr', 'reopen', String(number)]);
        log(`#${task.issue} CI を起こし直すために閉じた PR #${number} を開き直しました`);
      } catch (error) {
        await stopTask(task, `CI を起こし直すために閉じた PR #${number} を開き直せません。手動で開き直してください: ${String(error)}`);
      }
      return { launch: false };
    } else if (pulls.length) {
      await stopTask(task, 'PRがマージされずに閉じられました');
      return { launch: false };
    }
    return { launch: true, pr };
  };
}
