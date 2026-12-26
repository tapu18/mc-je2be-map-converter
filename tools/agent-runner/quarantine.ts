import type { BaseCi } from './base-ci.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import { checksFailed, hasLabel, headRun, mergeablePr, needsWorkerNow, waitsForCi } from './policy.ts';
import type { PullRequest, WorkflowRun } from './policy.ts';
import type { Store } from './state.ts';

export const quarantinePath = 'tools/server-test-quarantine.json';
/** Branches made by `npm run quarantine`. Only PRs from these branches are considered. */
export const quarantineBranchPrefix = 'quarantine/';
export const quarantineColumns = ['files', 'scenarios', 'playtests'] as const;
export type QuarantineColumn = typeof quarantineColumns[number];
export type Quarantine = Record<QuarantineColumn, Record<string, number>>;
export interface QuarantineEntry { column: QuarantineColumn; key: string; issue: number }

export function parseQuarantine(text: string): Quarantine {
  const value = JSON.parse(text) as Partial<Quarantine>;
  const unknown = Object.keys(value).filter(key => !(quarantineColumns as readonly string[]).includes(key));
  if (unknown.length) throw new Error(`${quarantinePath} に未知の欄がある: ${unknown.join(', ')}`);
  return { files: value.files ?? {}, scenarios: value.scenarios ?? {}, playtests: value.playtests ?? {} };
}

export const formatQuarantine = (value: Quarantine) => JSON.stringify(value, null, 2) + '\n';

const entriesOf = (value: Quarantine): QuarantineEntry[] =>
  quarantineColumns.flatMap(column => Object.entries(value[column]).map(([key, issue]) => ({ column, key, issue })));
const registered = (value: Quarantine, { column, key }: QuarantineEntry) => Object.hasOwn(value[column], key);

/** The entries `after` adds to `before`, or undefined if it also removes or changes one, or adds nothing valid. */
export function addedEntries(before: Quarantine, after: Quarantine): QuarantineEntry[] | undefined {
  if (entriesOf(before).some(({ column, key, issue }) => after[column][key] !== issue)) return undefined;
  const added = entriesOf(after).filter(entry => !registered(before, entry));
  return added.length && added.every(({ issue }) => Number.isSafeInteger(issue) && issue > 0) ? added : undefined;
}

export function withEntries(value: Quarantine, entries: QuarantineEntry[]): Quarantine {
  const result = structuredClone(value);
  for (const { column, key, issue } of entries) result[column][key] = issue;
  return result;
}

/** Commits the list on top of the tree of commit `treeOf` through the GitHub API, without touching any checkout. Returns the commit. */
export async function commitQuarantine(api: GitHub['api'], repo: string, value: Quarantine, treeOf: string, parents: string[], message: string): Promise<string> {
  const { tree: base } = await api<{ tree: { sha: string } }>(`repos/${repo}/git/commits/${treeOf}`);
  const tree = await api<{ sha: string }>(`repos/${repo}/git/trees`, '-f', `base_tree=${base.sha}`, '-f', `tree[][path]=${quarantinePath}`,
    '-f', 'tree[][mode]=100644', '-f', 'tree[][type]=blob', '-f', `tree[][content]=${formatQuarantine(value)}`);
  const commit = await api<{ sha: string }>(`repos/${repo}/git/commits`, '-f', `message=${message}`, '-f', `tree=${tree.sha}`,
    ...parents.flatMap(parent => ['-f', `parents[]=${parent}`]));
  return commit.sha;
}

type QuarantinePr = PullRequest & { author: { login: string } | null; isCrossRepository: boolean };
/**
 * The runner stops rerunning failed jobs at this attempt. Other flaky tests fail these full runs too.
 * The first attempt only waits for the turn of the full run (#1689), so the tests run up to three times.
 */
export const quarantineMaxAttempt = 4;
const waitMs = 15 * 60_000;

/**
 * Merges the registration-only PRs of `npm run quarantine` (#1636). They belong to no claimed issue, so
 * review.ts never sees them; the merge conditions are the same except that the diff, not an issue, limits them.
 * No worker is launched: failed jobs are rerun, conflicts are redone, and the rest is reported to PM.
 */
export function createQuarantine({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { state, save }: Pick<Store, 'state' | 'save'>, baseCi: Pick<BaseCi, 'baseSafety' | 'blocks'>) {
  const { api, ciRuns, gh, git, isTrusted, issue, json } = github;
  const list = async () => (await json<Pick<PullRequest, 'number' | 'headRefName'>[]>(['pr', 'list', '--state', 'open', '--base', config.base, '--limit', '200', '--json', 'number,headRefName']))
    .filter(pr => pr.headRefName.startsWith(quarantineBranchPrefix));
  const view = (number: number) => json<QuarantinePr>(['pr', 'view', String(number), '--json',
    'number,state,isDraft,baseRefName,headRefName,headRefOid,mergeStateStatus,reviewDecision,labels,closingIssuesReferences,statusCheckRollup,author,isCrossRepository']);
  const at = async (sha: string) => parseQuarantine(await git(['show', `${sha}:${quarantinePath}`]));
  const close = async (pr: QuarantinePr, reason: string) => {
    log(`隔離の PR #${pr.number} を閉じます: ${reason}`);
    await gh(['pr', 'close', String(pr.number), '--comment', `管理プログラムが閉じました: ${reason}`]);
  };
  const rerun = async (pr: QuarantinePr, run: WorkflowRun): Promise<string | undefined> => {
    const { databaseId: id, attempt = 1 } = run;
    if (id === undefined || attempt >= quarantineMaxAttempt) return `CI が試行 ${attempt} でも失敗`;
    const previous = state.quarantineReruns?.[id];
    // The API may report the old attempt for a while after a request.
    if (previous?.attempt === attempt && Date.now() - previous.at < waitMs) return undefined;
    // Persist before invoking gh: a lost response can still mean the rerun was accepted.
    (state.quarantineReruns ??= {})[id] = { attempt, at: Date.now() };
    await save();
    log(`隔離の PR #${pr.number} の CI run ${id} の失敗ジョブを再実行します（試行 ${attempt}/${quarantineMaxAttempt}）`);
    await gh(['run', 'rerun', String(id), '--failed']);
    return undefined;
  };
  /** Moves one PR forward. Returns why the runner cannot, for PM. */
  const advance = async (pr: QuarantinePr): Promise<string | undefined> => {
    if (pr.isCrossRepository || !await isTrusted({ body: '', author: pr.author, viewerDidAuthor: false })) return 'collaborator がこのリポジトリのブランチから出した PR ではない';
    if (pr.isDraft || hasLabel(pr, 'needs-approval')) return undefined; // Someone holds it on purpose.
    await git(['fetch', '--no-tags', 'origin', config.base, pr.headRefName]);
    const baseSha = (await git(['rev-parse', `origin/${config.base}`])).trim();
    const ancestor = (await git(['merge-base', baseSha, pr.headRefOid])).trim();
    const paths = (await git(['diff', '--no-renames', '--name-only', '-z', ancestor, pr.headRefOid])).split('\0').filter(Boolean);
    const added = paths.length === 1 && paths[0] === quarantinePath ? addedEntries(await at(ancestor), await at(pr.headRefOid)) : undefined;
    if (!added || pr.closingIssuesReferences.length) return `${quarantinePath} への追加だけの PR ではない（または Issue を閉じる）`;
    for (const number of new Set(added.map(entry => entry.issue))) {
      const tracking = await issue(number);
      if (tracking.state !== 'OPEN') { await close(pr, `追跡 Issue #${number} が閉じている。まだ落ちるなら、開き直してから npm run quarantine をやり直す`); return undefined; }
      if (hasLabel(tracking, 'needs-approval')) return undefined;
    }
    if (pr.reviewDecision === 'CHANGES_REQUESTED') return '変更要求がある';
    const current = await at(baseSha);
    if (added.every(entry => registered(current, entry))) { await close(pr, `${config.base} に登録済み`); return undefined; }
    if (baseCi.blocks(pr.number)) return undefined;
    if (needsWorkerNow(pr)) {
      // Two registrations touch neighbouring lines. Redo this one on the base; the merge commit needs no force push.
      if (added.some(entry => registered(current, entry))) return `登録の一部が ${config.base} にある`;
      const sha = await commitQuarantine(api, config.repo, withEntries(current, added), baseSha, [pr.headRefOid, baseSha], `${config.base} を取り込み、隔離の登録をやり直す`);
      await api(`repos/${config.repo}/git/refs/heads/${pr.headRefName}`, '-X', 'PATCH', '-f', `sha=${sha}`);
      log(`隔離の PR #${pr.number} の競合を解消しました。CI を待ちます`);
      return undefined;
    }
    const runs = await ciRuns(pr);
    if (mergeablePr(pr, config.base, runs)) {
      if (!await baseCi.baseSafety(pr, pr)) return undefined;
      await gh(['pr', 'merge', String(pr.number), '--merge', '--match-head-commit', pr.headRefOid]);
      log(`Merged #${pr.number}（隔離: ${added.map(entry => entry.key).join('、')}）`);
      // A leftover branch is harmless: the command resets it when the same test is registered again.
      await api(`repos/${config.repo}/git/refs/heads/${pr.headRefName}`, '-X', 'DELETE', '--silent').catch(() => {});
      return undefined;
    }
    const run = headRun(pr, runs);
    if (!run) {
      const seen = state.quarantineMissingCi?.[pr.number];
      if (seen?.headSha === pr.headRefOid) return Date.now() - seen.since >= waitMs ? 'pull_request の CI が 15 分以上登録されない' : undefined;
      (state.quarantineMissingCi ??= {})[pr.number] = { headSha: pr.headRefOid, since: Date.now() };
      await save();
      return undefined;
    }
    if (waitsForCi(pr, runs)) { log(`隔離の PR #${pr.number} CI 待ち`); return undefined; }
    return checksFailed(pr) || run.conclusion !== 'success' ? rerun(pr, run) : undefined;
  };
  return {
    refresh: async () => {
      const stuck: string[] = [];
      try {
        for (const pr of await list()) {
          try {
            const reason = await advance(await view(pr.number));
            if (reason) { stuck.push(`隔離の PR #${pr.number}：${reason}`); log(stuck.at(-1)!); }
          } catch (error) { log(`隔離の PR #${pr.number} を確認できません: ${String(error)}`); }
        }
      } catch (error) { log(`隔離の PR の一覧を取得できません: ${String(error)}`); return; }
      if (stuck.length) state.quarantineStuck = stuck;
      else delete state.quarantineStuck;
      await save();
    },
  };
}
