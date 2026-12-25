import { createHash } from 'node:crypto';
import { isFailedJob, parseFailedTests } from '../flaky-tests.ts';
import { hasLabel, inertBaseChange, mainlineConclusion, recoveryIssueFor } from './policy.ts';
import type { Issue, WorkflowRun } from './policy.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Store } from './state.ts';

type FullRun = WorkflowRun & { databaseId: number; attempt: number; createdAt: string };
type Job = { databaseId: number; name: string; conclusion: string | null; url: string };
type Failure = { name: string; job: string; url: string };
type RecoveryIssue = Issue & { author: { login: string } | null; createdAt: string; closedAt: string | null; milestone?: { title: string } | null };

const listed = 100; // Keep issue bodies and comments below GitHub's 65,536 characters.
const hour = 60 * 60 * 1000;
/** The planned interval of the periodic runs in ci.yml, and the runs per day it allows (#1343). */
export const fullIntervalMs = 3 * hour;
export const fullRunsPerDay = 24 * hour / fullIntervalMs;
/** GitHub may keep listing the finished first attempt for a while after a rerun request. */
const rerunLagMs = hour / 4;
const hash = (name: string) => createHash('sha256').update(name).digest('hex').slice(0, 16);
const testsMarker = (failures: Failure[]) => `<!-- agent-runner-full-ci-tests:${failures.map(({ name }) => hash(name)).join(',')} -->`;
const markedTests = (text: string) => [...text.matchAll(/<!-- agent-runner-full-ci-tests:([0-9a-f,]*) -->/g)].flatMap(match => match[1]!.split(','));
const listedTests = (text: string) => [...text.matchAll(/^- `(.+)`（\[/gm)].map(match => match[1]!);
/**
 * Marks written by workers, one line per test that always fails on the base (docs/workflow.md, #1493): `file > test`
 * as in Vitest's FAIL line, or a leading part of it such as the file alone.
 */
const workerMarks = (text: string) => [...text.matchAll(/^[ \t]*<!-- agent-runner-failed-test: (\S.*?) -->[ \t]*\r?$/gm)]
  // Reading it as a FAIL line drops the retry note that a worker may have copied along.
  .flatMap(match => parseFailedTests(`FAIL  ${match[1]!}`).map(({ file, test }) => match[1]!.includes(' > ') ? `${file} > ${test}` : file));
const plain = (name: string) => name.replaceAll('`', "'"); // As in the list of failed tests in our issues.
const covers = (mark: string, name: string) => plain(name) === plain(mark) || plain(name).startsWith(`${plain(mark)} > `);
const issueFields = ['--limit', '100', '--json', 'number,title,body,state,labels,milestone,comments,author,createdAt,closedAt'];
const filedSearch = '"agent-runner full CI run" in:title';
const markedSearch = '"agent-runner-failed-test"';

/**
 * Watches the full runs on the base (#1343): periodic, nightly and dispatched ones. GitHub starts cron runs hours
 * late or not at all, so it also dispatches a run when none started for the planned interval (#1445). A red run is rerun once and then filed as a
 * recovery issue. It never stops merges: only the base's push CI does (base-ci.ts).
 */
export function createFullCi({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, { state, save }: Pick<Store, 'state' | 'save'>) {
  const { claimsOf, comment, gh, git, hasMarker, isTrusted, jobLog, json } = github;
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
    if (!good) return `- 最後に成功した全件: 直近 ${runs.length} 件の全件の実行にない`;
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
    '落ちたテスト:', '', ...failures.slice(0, listed).map(({ name, job, url: link }) => `- \`${plain(name)}\`（[${job}](${link})）`),
    ...(failures.length > listed ? [`- ほか ${failures.length - listed} 件`] : []), '', testsMarker(failures),
  ].join('\n');

  const searchIssues = (issueState: 'all' | 'open', search: string) =>
    json<RecoveryIssue[]>(['issue', 'list', '--state', issueState, '--search', search, ...issueFields]);
  /** The body and the marked comments, leaving out what people other than collaborators wrote. */
  const trustedTexts = async (item: RecoveryIssue): Promise<string[]> => {
    const texts = await isTrusted({ body: item.body, author: item.author, viewerDidAuthor: false }) ? [item.body] : [];
    for (const entry of item.comments)
      if (/agent-runner-(?:full-ci-tests|failed-test):/.test(entry.body) && await isTrusted(entry)) texts.push(entry.body);
    return texts;
  };

  /** Put a worker-filed issue in the queue like one of ours. Its state stays if somebody already set one or works on it. */
  const queue = async (item: RecoveryIssue): Promise<void> => {
    const decided = item.labels.some(({ name }) => name.startsWith('status:')) || hasLabel(item, 'needs-approval') || hasLabel(item, 'owner-task') ||
      (await claimsOf(item)).length > 0;
    await gh(['issue', 'edit', String(item.number), '--add-label', 'priority:high', ...(decided ? [] : ['--add-label', 'status:ready']),
      ...(config.milestones && !config.milestones.includes(item.milestone?.title ?? '') ? ['--milestone', config.milestones[0]!] : [])]);
  };

  const report = async (runs: FullRun[], run: FullRun): Promise<number[]> => {
    const id = run.databaseId;
    const failures = await failuresOf(run);
    const range = await rangeOf(runs, run);
    const filed = await searchIssues('all', filedSearch);
    // A worker may have filed the failure first, with the run ID in the title or the tests in marks (docs/workflow.md).
    const named = await searchIssues('open', `${id} in:title`);
    const marked = await searchIssues('all', markedSearch);
    const byRun = recoveryIssueFor(named, id);
    const candidates: { item: RecoveryIssue; texts: string[]; covered: Failure[]; adopt: boolean }[] = [];
    for (const item of [...new Map([...filed, ...named, ...marked].map(entry => [entry.number, entry])).values()].sort((a, b) => a.number - b.number)) {
      // An issue closed after this run started was fixed (or judged) later than the commit under test.
      if (item.state !== 'OPEN' && !(item.closedAt && Date.parse(item.closedAt) > Date.parse(run.createdAt))) continue;
      candidates.push({ item, texts: await trustedTexts(item), covered: [], adopt: item.number === byRun });
    }
    let rest = failures;
    const assign = (candidate: typeof candidates[number], matches: (name: string) => boolean): boolean => {
      const covered = rest.filter(({ name }) => matches(name));
      rest = rest.filter(failure => !covered.includes(failure));
      candidate.covered.push(...covered);
      return covered.length > 0;
    };
    // Issues that already track a test come before worker-filed ones that would be adopted for it now.
    for (const candidate of candidates) {
      const known = new Set(candidate.texts.flatMap(markedTests));
      assign(candidate, name => candidate.adopt || known.has(hash(name)));
    }
    for (const candidate of candidates) {
      const marks = candidate.texts.flatMap(workerMarks);
      if (assign(candidate, name => marks.some(mark => covers(mark, name)))) candidate.adopt = true;
    }
    const issues: number[] = [];
    for (const { item, texts, covered, adopt } of candidates) {
      if (!covered.length) continue;
      issues.push(item.number);
      if (item.state !== 'OPEN') continue;
      // Queue first: once the comment is written, the next run finds the issue by our marker and leaves its labels alone.
      if (adopt) await queue(item);
      // The run may already be written here if the state was lost after the last write.
      if (!texts.some(text => text.includes(url(`actions/runs/${id}`) + '（')))
        await comment(item.number, `${config.base} の全件 CI で、再実行後も同じテストが失敗しました。\n\n${details(run, covered, range)}`);
    }
    if (rest.length) {
      const created = (await gh(['issue', 'create',
        '--title', `agent-runner full CI run ${id}: ${rest[0]!.name.slice(0, 120)}${rest.length > 1 ? ` ほか ${rest.length - 1} 件` : ''}`,
        '--body', `${config.base} の全件 CI が、失敗ジョブの再実行後も失敗しています。自動マージは止めていません。原因を直すか、変更と無関係な揺れなら docs/workflow.md の「揺れる実機テスト」に従って隔離してください。\n\n` +
          `${details(run, rest, range)}\n\n## 完了条件\n\n- [ ] 落ちたテストが、修正 PR の CI（変更したテスト自身か \`ci:full\` ラベル）で成功する、または隔離して追跡 Issue に記録されている\n- [ ] \`npm run check\` が通る`,
        '--label', 'status:ready', '--label', 'priority:high', '--label', 'type:bug',
        ...(config.milestones ? ['--milestone', config.milestones[0]!] : [])])).trim();
      const number = Number(/\/issues\/(\d+)$/.exec(created)?.[1]);
      if (!Number.isSafeInteger(number) || number < 1) throw new Error(`Cannot read the recovery issue number for run ${id}`);
      issues.push(number);
    }
    return issues;
  };

  /**
   * When a recovery issue closes, tell the open issues about the same tests once (#1493): PRs may wait for one of them
   * although the base is fixed. Whether to close it stays with a worker or PM.
   */
  const announceClosed = async (): Promise<void> => {
    const pending = new Set(Object.values(state.fullRecovery ?? {}).flatMap(({ issues = [] }) => issues));
    for (const number of state.fullClosed ?? []) pending.delete(number);
    for (const number of pending) {
      const closed = await json<RecoveryIssue>(['issue', 'view', String(number), '--json', issueFields.at(-1)!]);
      if (closed.state === 'OPEN') continue;
      const texts = await trustedTexts(closed);
      const names = texts.flatMap(text => [...listedTests(text), ...workerMarks(text)]);
      const hashes = new Set(texts.flatMap(markedTests));
      const marker = `<!-- agent-runner-recovery-closed:${number} -->`;
      const open = [...await searchIssues('open', filedSearch), ...await searchIssues('open', markedSearch)];
      for (const item of new Map(open.map(entry => [entry.number, entry])).values()) {
        // An issue filed after the close reports a new failure.
        if (item.number === number || !closed.closedAt || Date.parse(item.createdAt) > Date.parse(closed.closedAt)) continue;
        const others = await trustedTexts(item);
        const same = others.flatMap(markedTests).some(test => hashes.has(test)) ||
          others.flatMap(workerMarks).some(mark => hashes.has(hash(mark)) || names.some(name => covers(mark, name)));
        if (!same || await hasMarker(item, marker)) continue;
        await comment(item.number, `${marker}\n同じテストの復旧 Issue #${number} が閉じました。${config.base} の先端でこの Issue のテストがまだ落ちるかを確かめ、` +
          '直っていれば、この Issue を閉じてください（この Issue を待つ Issue が再開できます）。管理プログラムは自動では閉じません。');
        log(`#${item.number}: 同じテストの復旧 Issue #${number} が閉じたことをコメントしました`);
      }
      (state.fullClosed ??= []).push(number);
      await save();
    }
  };

  /** Runs dispatched on the base count too, whether a person or this runner started them. Newest first. */
  const fullRuns = async (): Promise<FullRun[]> => (await Promise.all(['schedule', 'workflow_dispatch'].map(event =>
    json<FullRun[]>(['run', 'list', '--workflow', 'ci.yml', '--branch', config.base, '--event', event, '--limit', '100',
      '--json', 'databaseId,attempt,headSha,event,status,conclusion,createdAt'])))).flat().sort((a, b) => b.databaseId - a.databaseId);

  /** Rerun or file the newest full run if it is red. Returns true while a requested rerun may still be starting. */
  const recover = async (runs: FullRun[]): Promise<boolean> => {
    const run = runs.find(entry => entry.conclusion !== 'cancelled');
    if (!run || run.status !== 'completed' || run.conclusion === 'success') return false;
    const id = run.databaseId;
    const recovery = state.fullRecovery?.[id] ?? {};
    if (recovery.issues) return false;
    if (run.attempt === 1 && recovery.rerunRequested) return Date.now() - (recovery.rerunAt ?? 0) < rerunLagMs;
    if (await conclusionOf(run) === 'success') return false;
    (state.fullRecovery ??= {})[id] = recovery;
    if (run.attempt === 1) {
      // Persist first, as in base-ci.ts: a lost response can still mean the request was accepted.
      recovery.rerunRequested = true;
      recovery.rerunAt = Date.now();
      await save();
      log(`${config.base} の全件 CI run ${id} の失敗ジョブを再実行します（自動マージは続けます）`);
      await gh(['run', 'rerun', String(id), '--failed']);
      return true;
    }
    recovery.issues = await report(runs, run);
    await save();
    log(`${config.base} の全件 CI run ${id} が再実行後も失敗。復旧 Issue ${recovery.issues.map(number => `#${number}`).join(' ')}（自動マージは続けます）`);
    return false;
  };

  /** Dispatch a full run when cron has not started one for the interval and the base has changed since. */
  const startIfLate = async (runs: FullRun[]): Promise<void> => {
    if (runs.some(run => run.status !== 'completed')) return;
    const now = Date.now();
    if (state.fullStart && now - state.fullStart.at < fullIntervalMs) return;
    // A cancelled run was replaced or stopped, so it did not test its commit.
    const started = runs.filter(run => run.conclusion !== 'cancelled');
    const last = started[0];
    if (last && now - Date.parse(last.createdAt) < fullIntervalMs) return;
    // Late cron runs can bunch up. Never add to a day that already has the planned number of runs.
    if (started.filter(run => now - Date.parse(run.createdAt) < 24 * hour).length >= fullRunsPerDay) return;
    if (last) {
      const changed = (await git(['diff', '--no-renames', '--name-only', '-z', last.headSha, `origin/${config.base}`])).split('\0').filter(Boolean);
      if (changed.every(inertBaseChange)) return;
    }
    // Persist first: a lost response can still mean the request was accepted.
    state.fullStart = { at: now };
    await save();
    log(`${config.base} の全件 CI を起動します（最後の開始: ${last?.createdAt ?? 'なし'}）`);
    await gh(['workflow', 'run', 'ci.yml', '--ref', config.base, '-f', 'periodic=true']);
  };

  return {
    /** Announce closed recovery issues, handle the newest full run, then start one if cron is late. Failures here are logged and never hold merges. */
    refresh: async (): Promise<void> => {
      try { await announceClosed(); }
      catch (error) { log(`閉じた復旧 Issue を確認できません（自動マージは続けます）: ${String(error)}`); }
      try {
        const runs = await fullRuns();
        if (!await recover(runs)) await startIfLate(runs);
      } catch (error) { log(`全件 CI を確認・起動できません（自動マージは続けます）: ${String(error)}`); }
    },
  };
}
