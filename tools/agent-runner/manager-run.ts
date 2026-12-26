import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { agentInput, AgentLaunchError } from './agent.ts';
import { managerArguments } from './config.ts';
import { managerDue, managerPrompt, managerReport, managerUrgency, urgencyCandidate } from './manager.ts';
import type { ManagerState, UrgencyIssue } from './manager.ts';
import { stuckPrs } from './policy.ts';
import type { Issue } from './policy.ts';
import { command, CommandError } from './process.ts';
import { followProgress } from './progress.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Limits } from './limits.ts';
import type { Store } from './state.ts';

// Early PM triggers (#610): read-only; only issues updated since `since` are fetched in detail.
export async function urgencyReasons({ config }: Pick<Context, 'config'>, { api, claimsOf, isTrusted, json }: GitHub, since: number): Promise<string[]> {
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
}

/**
 * Returns a function that runs PM when it is due; it resolves to whether PM ran.
 * With `busy` workers PM never starts; 'waiting' tells the caller to let them finish first.
 */
export function createManagerRun(context: Context, github: GitHub, { state, save }: Store, { holdReason, limited, recordLimit }: Limits) {
  const { config, log, root, signal, stateDir } = context;
  const managerArgs = managerArguments(config);
  return async (idle: boolean, busy = 0): Promise<boolean | 'waiting'> => {
    let reasons: string[] = [];
    if (!managerDue(config.manager, state.manager, Date.now(), idle)) {
      // Fetch only when urgency alone would decide: past minIntervalSeconds and under the daily cap.
      if (!state.manager || !managerDue(config.manager, state.manager, Date.now(), idle, true)) return false;
      try { reasons = await urgencyReasons(context, github, state.manager.lastFinishedAt ?? state.manager.lastStartedAt); }
      catch (error) { log(`[PM] 前倒し条件を確認できません: ${String(error)}`); return false; }
      if (!reasons.length) return false;
    }
    if (limited(config.manager.agent)) { log(`[PM] ${config.manager.agent} は${holdReason(config.manager.agent)}見送り中`); return false; }
    if (busy) { log(`[PM] 起動時刻です。実行中の worker ${busy} 件の終了を待ちます（新しい worker は起動しません）`); return 'waiting'; }
    const previous = state.manager;
    const day = new Date().toISOString().slice(0, 10);
    const manager: ManagerState = {
      day, runs: (previous?.day === day ? previous.runs : 0) + 1, lastStartedAt: Date.now(),
    };
    state.manager = manager;
    await save(); // Record before spawning: restarting must not repeatedly launch PM.
    const logfile = join(stateDir, `manager-${manager.lastStartedAt}.log`);
    log(`[PM] ${reasons.length ? `前倒し（${reasons.join('、')}）` : idle ? '着手可能な作業なし' : '定期巡回'}: ${config.manager.agent} 起動（本日 ${manager.runs}/${config.manager.maxRunsPerDay}）、log=${logfile}`);
    const stuck = [...stuckPrs(state.tasks), ...(state.quarantineStuck ?? [])];
    const progress = await followProgress(logfile, message => log(`[PM] ${message}`));
    try {
      await command(config.manager.agent, managerArgs, {
        onSpawn: pid => { manager.pid = pid; save().catch(error => log(`状態の保存に失敗: ${String(error)}`)); },
        cwd: root, timeoutMs: config.manager.timeoutSeconds * 1000, signal, log: logfile,
        input: agentInput(config.manager.agent, managerPrompt(config.repo, config.base, config.milestones?.join('、'), config.manager.instructions, join(stateDir, 'manager-latest.md')) +
          (reasons.length ? `\n\n## 今回の前倒しの理由\n${reasons.map(reason => `- ${reason}`).join('\n')}` : '') +
          (stuck.length ? `\n\n## 止まっている PR\n管理プログラムでは復旧できません。報告の「止まっている PR」に載せてください。\n${stuck.map(line => `- ${line}`).join('\n')}` : '') + (state.codeWarning ? `\n\n${state.codeWarning}` : '')),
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
}
