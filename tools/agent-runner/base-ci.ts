import { baseMergeDecision, isBaseEvent, latestBaseRun, recoveryIssueFor } from './policy.ts';
import type { Issue, PullRequest, WorkflowRun } from './policy.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Store } from './state.ts';

export type BaseCi = ReturnType<typeof createBaseCi>;

/** Watches the base branch's push and nightly schedule CI: reruns or files failures and stops merges onto a broken base. */
export function createBaseCi({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { state, save }: Pick<Store, 'state' | 'save'>) {
  const { api, baseRuns, gh, git, hasMarker, issue, json } = github;
  const reportBaseFailure = async (run: WorkflowRun) => {
    const marker = `<!-- agent-runner-base-ci:${run.headSha} -->`;
    const associated = await api<{ number: number }[]>(`repos/${config.repo}/commits/${run.headSha}/pulls`);
    for (const pull of associated) {
      const details = await json<{ closingIssuesReferences: { number: number }[] }>(['pr', 'view', String(pull.number), '--json', 'closingIssuesReferences']);
      for (const ref of details.closingIssuesReferences) {
        const target = await issue(ref.number);
        if (!await hasMarker(target, marker))
          await gh(['issue', 'comment', String(ref.number), '--body', `${marker}\n${config.base} の ${run.event} CI が ${run.conclusion} です（commit ${run.headSha}、PR #${pull.number}）。自動マージを停止します。Actions の CI を調査してください。`]);
        return;
      }
    }
    const existing = await json<{ number: number }[]>(['issue', 'list', '--state', 'all', '--search', `agent-runner base CI ${run.headSha} in:title`, '--json', 'number']);
    if (!existing.length) await gh(['issue', 'create', '--title', `agent-runner base CI ${run.headSha}`, '--body', `${marker}\n${config.base} の ${run.event} CI が ${run.conclusion} です。自動マージを停止しています。Actions の CI を調査してください。`]);
  };
  const recoverBase = async (run: WorkflowRun, baseSha: string): Promise<number | undefined> => {
    const id = run.databaseId;
    if (!id || !run.attempt || run.headSha !== baseSha) return undefined;
    const recovery = ((state.baseRecovery ??= {})[id] ??= {});
    if (run.attempt === 1) {
      if (!recovery.rerunRequested) {
        // Persist the request before invoking gh: a lost response can still mean it was accepted.
        recovery.rerunRequested = true;
        await save();
        log(`${config.base} の ${run.event} CI run ${id} の失敗ジョブを再実行します`);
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
      log(`${config.base} の ${run.event} CI run ${id} の既存 Issue #${number} を復旧 Issue として使います`);
      await gh(['issue', 'edit', String(number), '--add-label', 'priority:high',
        ...(config.milestones && !config.milestones.includes(milestone ?? '') ? ['--milestone', config.milestones[0]!] : [])]);
    }
    if (number === undefined) {
      const url = (await gh(['issue', 'create', '--title', title,
        '--body', `${config.base} の ${run.event} CI が再実行後も失敗しています。Actions の失敗ジョブを調べ、base CI を復旧してください。\n\n` +
          `- Run: https://github.com/${config.repo}/actions/runs/${id}\n- Commit: \`${run.headSha}\`\n- 試行: ${run.attempt}\n\n` +
          '## 完了条件\n\n- 修正 PR の CI が成功し、失敗したジョブの対象を検証できる。',
        '--label', 'status:ready', '--label', 'priority:high', '--label', 'type:bug',
        ...(config.milestones ? ['--milestone', config.milestones[0]!] : [])])).trim();
      number = Number(/\/issues\/(\d+)$/.exec(url)?.[1]);
      if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Cannot read the recovery issue number for run ${id}`);
    }
    recovery.issue = number;
    await save();
    log(`${config.base} の ${run.event} CI run ${id} が再実行後も失敗。復旧 Issue #${number}`);
    return number;
  };

  // Keep the red-base decision for unrelated PRs for the rest of the tick (#533).
  let baseBlocked: { repairIssue?: number | undefined } | undefined;
  const baseBlock = async (runs: WorkflowRun[], baseSha: string): Promise<typeof baseBlocked> => {
    const latest = latestBaseRun(runs);
    const rerunPending = runs.slice(0, latest ? runs.indexOf(latest) : runs.length)
      .some(run => isBaseEvent(run.event) && run.status !== 'completed' &&
        ((run.attempt ?? 0) > 1 || (run.databaseId !== undefined && state.baseRecovery?.[run.databaseId]?.rerunRequested)));
    if (rerunPending) return {};
    if (latest?.conclusion === 'failure') return { repairIssue: await recoverBase(latest, baseSha) };
    return undefined;
  };
  const baseSafety = async (pr: PullRequest, item: Issue): Promise<boolean> => {
    if (baseBlocked && baseBlocked.repairIssue !== item.number) return false;
    const runs = await baseRuns();
    const latest = latestBaseRun(runs);
    if (!latest) { log(`${config.base} の完了した push/schedule CI がないため自動マージ停止`); return false; }
    if (latest.conclusion !== 'success' && latest.conclusion !== 'failure') {
      baseBlocked = {};
      const reason = latest.conclusion === 'cancelled' ? '（より新しい push/schedule CI がないため失敗扱い）' : '';
      const runId = latest.databaseId === undefined ? '' : ` run ${latest.databaseId}`;
      log(`${config.base} ${latest.event} CI${runId} ${latest.headSha}: ${latest.conclusion}${reason}。自動マージ停止`);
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

  return {
    baseSafety,
    /** Forget the previous tick's decision. */
    reset: () => { baseBlocked = undefined; },
    /** Decide once per tick whether merges must wait, starting recovery if the base is red. */
    refresh: async () => {
      try {
        const baseSha = (await git(['rev-parse', `origin/${config.base}`])).trim();
        baseBlocked = await baseBlock(await baseRuns(), baseSha);
      } catch (error) {
        baseBlocked = {};
        log(`${config.base} の base CI の復旧状況を確認できません。自動マージ停止: ${String(error)}`);
      }
    },
    /** Whether merging this issue's PR must wait; only the repair issue may pass a red base. */
    blocks: (issueNumber: number) => baseBlocked !== undefined && baseBlocked.repairIssue !== issueNumber,
  };
}
