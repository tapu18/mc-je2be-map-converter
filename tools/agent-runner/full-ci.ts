import { createHash } from 'node:crypto';
import { isFailedJob, parseFailedTests } from '../flaky-tests.ts';
import { mainlineConclusion, recoveryIssueFor } from './policy.ts';
import type { Issue, WorkflowRun } from './policy.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Store } from './state.ts';

type FullRun = WorkflowRun & { databaseId: number; attempt: number; createdAt: string };
type Job = { databaseId: number; name: string; conclusion: string | null; url: string };
type Failure = { name: string; job: string; url: string };
type RecoveryIssue = Pick<Issue, 'number' | 'title' | 'body' | 'state' | 'comments'> & { author: { login: string } | null; closedAt: string | null };

const listed = 100; // Keep issue bodies and comments below GitHub's 65,536 characters.
const hash = (name: string) => createHash('sha256').update(name).digest('hex').slice(0, 16);
const testsMarker = (failures: Failure[]) => `<!-- agent-runner-full-ci-tests:${failures.map(({ name }) => hash(name)).join(',')} -->`;
const markedTests = (text: string) => [...text.matchAll(/<!-- agent-runner-full-ci-tests:([0-9a-f,]*) -->/g)].flatMap(match => match[1]!.split(','));

/**
 * Watches the periodic and nightly full runs on the base (#1343). A red run is rerun once and then filed as a
 * recovery issue. It never stops merges: only the base's push CI does (base-ci.ts).
 */
export function createFullCi({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { state, save }: Pick<Store, 'state' | 'save'>) {
  const { comment, gh, git, isTrusted, jobLog, json } = github;
  const url = (path: string) => `https://github.com/${config.repo}/${path}`;
  const jobsOf = async (run: FullRun) => (await json<{ jobs: Job[] }>(['run', 'view', String(run.databaseId), '--json', 'jobs'])).jobs;
  // quarantine-* failures alone do not make a full run red (#1086).
  const conclusionOf = async (run: FullRun) => run.conclusion === 'failure' ? mainlineConclusion(await jobsOf(run)) : run.conclusion;

  const failuresOf = async (run: FullRun): Promise<Failure[]> => {
    const found = new Map<string, Failure>();
    for (const job of (await jobsOf(run)).filter(isFailedJob)) {
      let names: string[] = [];
      try { names = parseFailedTests(await jobLog(job.databaseId)).map(({ file, test }) => `${file} > ${test}`); }
      catch (error) { log(`ジョブ ${job.name} のログを読めません: ${String(error)}`); }
      // Setup failures and timeouts have no Vitest failure line. Shard numbers move, so this name is only a fallback.
      for (const name of names.length ? names : [`ジョブ ${job.name}`]) if (!found.has(name)) found.set(name, { name, job: job.name, url: job.url });
    }
    return found.size ? [...found.values()] : [{ name: `実行の結論 ${run.conclusion}`, job: '不明', url: url(`actions/runs/${run.databaseId}`) }];
  };

  /** Commits since the last green full run, which contain the cause unless the test is flaky. */
  const rangeOf = async (runs: FullRun[], run: FullRun): Promise<string> => {
    let good: FullRun | undefined;
    for (const older of runs.slice(runs.indexOf(run) + 1)) {
      if (older.status === 'completed' && await conclusionOf(older) === 'success') { good = older; break; }
    }
    if (!good) return `- 最後に成功した全件: 直近 ${runs.length} 件の定期実行にない`;
    const head = `- 最後に成功した全件: ${url(`actions/runs/${good.databaseId}`)}（\`${good.headSha}\`）\n`;
    if (good.headSha === run.headSha) return `${head}- コミットの範囲: なし（同じコミットで成功していた。揺れか環境の変化の可能性がある）`;
    const range = `- コミットの範囲: [\`${good.headSha.slice(0, 8)}...${run.headSha.slice(0, 8)}\`](${url(`compare/${good.headSha}...${run.headSha}`)})`;
    try {
      const commits = (await git(['log', '--first-parent', '--format=%h %s', `${good.headSha}..${run.headSha}`])).split('\n').filter(Boolean);
      return [head + range, ...commits.slice(0, 50).map(line => `  - ${line}`), ...(commits.length > 50 ? [`  - ほか ${commits.length - 50} 件`] : [])].join('\n');
    } catch (error) {
      log(`全件 CI のコミットの範囲を読めません: ${String(error)}`);
      return head + range;
    }
  };

  const details = (run: FullRun, failures: Failure[], range: string) => [
    `- Run: ${url(`actions/runs/${run.databaseId}`)}（試行 ${run.attempt}）`, `- Commit: \`${run.headSha}\``, range, '',
    '落ちたテスト:', '', ...failures.slice(0, listed).map(({ name, job, url: link }) => `- \`${name.replaceAll('`', "'")}\`（[${job}](${link})）`),
    ...(failures.length > listed ? [`- ほか ${failures.length - listed} 件`] : []), '', testsMarker(failures),
  ].join('\n');

  const report = async (runs: FullRun[], run: FullRun): Promise<number[]> => {
    const id = run.databaseId;
    const failures = await failuresOf(run);
    const range = await rangeOf(runs, run);
    const fields = ['--limit', '100', '--json', 'number,title,body,state,comments,author,closedAt'];
    const filed = await json<RecoveryIssue[]>(['issue', 'list', '--state', 'all', '--search', '"agent-runner full CI run" in:title', ...fields]);
    // A worker may have filed the run first, with its ID in the title (docs/workflow.md).
    const named = await json<RecoveryIssue[]>(['issue', 'list', '--state', 'open', '--search', `${id} in:title`, ...fields]);
    const adopted = recoveryIssueFor(named, id);
    const issues: number[] = [];
    let rest = failures;
    for (const item of [...new Map([...filed, ...named].map(entry => [entry.number, entry])).values()].sort((a, b) => a.number - b.number)) {
      // An issue closed after this run started was fixed (or judged) later than the commit under test.
      if (item.state !== 'OPEN' && !(item.closedAt && Date.parse(item.closedAt) > Date.parse(run.createdAt))) continue;
      const texts = await isTrusted({ body: item.body, author: item.author, viewerDidAuthor: false }) ? [item.body] : [];
      for (const entry of item.comments) if (entry.body.includes('agent-runner-full-ci-tests:') && await isTrusted(entry)) texts.push(entry.body);
      const known = new Set(texts.flatMap(markedTests));
      const covered = item.number === adopted ? rest : rest.filter(({ name }) => known.has(hash(name)));
      if (!covered.length) continue;
      rest = rest.filter(failure => !covered.includes(failure));
      issues.push(item.number);
      // The run may already be written here if the state was lost after the last write.
      if (item.state === 'OPEN' && !texts.some(text => text.includes(url(`actions/runs/${id}`) + '（')))
        await comment(item.number, `${config.base} の定期の全件 CI で、再実行後も同じテストが失敗しました。\n\n${details(run, covered, range)}`);
      if (item.number === adopted) await gh(['issue', 'edit', String(item.number), '--add-label', 'priority:high']);
    }
    if (rest.length) {
      const created = (await gh(['issue', 'create',
        '--title', `agent-runner full CI run ${id}: ${rest[0]!.name.slice(0, 120)}${rest.length > 1 ? ` ほか ${rest.length - 1} 件` : ''}`,
        '--body', `${config.base} の定期の全件 CI が、失敗ジョブの再実行後も失敗しています。自動マージは止めていません。原因を直すか、変更と無関係な揺れなら docs/workflow.md の「揺れる実機テスト」に従って隔離してください。\n\n` +
          `${details(run, rest, range)}\n\n## 完了条件\n\n- [ ] 落ちたテストが、修正 PR の CI（変更したテスト自身か \`ci:full\` ラベル）で成功する、または隔離して追跡 Issue に記録されている\n- [ ] \`npm run check\` が通る`,
        '--label', 'status:ready', '--label', 'priority:high', '--label', 'type:bug',
        ...(config.milestones ? ['--milestone', config.milestones[0]!] : [])])).trim();
      const number = Number(/\/issues\/(\d+)$/.exec(created)?.[1]);
      if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Cannot read the recovery issue number for run ${id}`);
      issues.push(number);
    }
    return issues;
  };

  return {
    /** Handle the newest full run once per tick. Failures here are logged and never hold merges. */
    refresh: async (): Promise<void> => {
      try {
        const runs = await json<FullRun[]>(['run', 'list', '--workflow', 'ci.yml', '--branch', config.base, '--event', 'schedule', '--limit', '100',
          '--json', 'databaseId,attempt,headSha,event,status,conclusion,createdAt']);
        const run = runs.find(entry => entry.conclusion !== 'cancelled');
        if (!run || run.status !== 'completed' || run.conclusion === 'success') return;
        const id = run.databaseId;
        const recovery = state.fullRecovery?.[id] ?? {};
        if (recovery.issues || (run.attempt === 1 && recovery.rerunRequested)) return;
        if (await conclusionOf(run) === 'success') return;
        (state.fullRecovery ??= {})[id] = recovery;
        if (run.attempt === 1) {
          // Persist first, as in base-ci.ts: a lost response can still mean the request was accepted.
          recovery.rerunRequested = true;
          await save();
          log(`${config.base} の定期の全件 CI run ${id} の失敗ジョブを再実行します（自動マージは続けます）`);
          await gh(['run', 'rerun', String(id), '--failed']);
          return;
        }
        recovery.issues = await report(runs, run);
        await save();
        log(`${config.base} の定期の全件 CI run ${id} が再実行後も失敗。復旧 Issue ${recovery.issues.map(number => `#${number}`).join(' ')}（自動マージは続けます）`);
      } catch (error) { log(`定期の全件 CI を確認できません（自動マージは続けます）: ${String(error)}`); }
    },
  };
}
