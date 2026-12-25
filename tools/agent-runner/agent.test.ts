import { expect, it } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentArguments, agentInput, failedBeforeWork, limitResetAt, usageLimit, workerPrompt } from './agent.ts';

it('does not combine Codex automatic approval with an explicit sandbox', () => {
  const args = agentArguments('codex', ['--approve-for-me']);
  expect(args).toContain('--approve-for-me');
  expect(args).not.toContain('--sandbox');
  expect(args.at(-1)).toBe('-');
  expect(agentArguments('codex', [])).toContain('workspace-write');
  expect(agentArguments('codex', ['--sandbox=read-only'])).not.toContain('--sandbox');
  expect(() => agentArguments('codex', ['--approve-for-me', '--sandbox', 'workspace-write'])).toThrow('cannot be combined');
});

it('includes the actionable retry reasons and failed check names', () => {
  const task = { claim: 'worker', issue: 229, worktree: '/work', branch: 'branch', attempts: 2 };
  const item = { number: 229, title: '', body: '', state: 'OPEN', labels: [], comments: [] };
  const pr = { number: 42, state: 'OPEN', isDraft: true, baseRefName: 'main', headRefName: 'branch', headRefOid: 'sha', mergeStateStatus: 'DIRTY', reviewDecision: '', labels: [], closingIssuesReferences: [], statusCheckRollup: [
    { name: 'check', conclusion: 'FAILURE', detailsUrl: 'https://github.com/owner/repo/actions/runs/1/job/2' }, { context: 'legacy', state: 'ERROR', targetUrl: 'https://ci.example/3' }, { name: 'plain', conclusion: 'FAILURE' }, { name: 'passed', conclusion: 'SUCCESS' },
  ] };
  const prompt = workerPrompt({ task, item, repo: 'owner/repo', root: '/repo', base: 'main', pr });
  expect(prompt).toContain('前回の実行は完了条件を満たさず終了');
  expect(prompt).toContain('main を取り込んで競合を解き、ローカルの検証を通して push して');
  expect(prompt).toContain('失敗したチェック: check（https://github.com/owner/repo/actions/runs/1/job/2）、legacy（https://ci.example/3）、plain。');
  expect(prompt).not.toContain('passed');
  expect(prompt).toContain('ローカルで確かめられる完了条件を満たすか、時間切れまで続けて');
  expect(prompt).toContain('gh issue list --state all --search');
  expect(prompt).toContain('マイルストーンを必ず設定');
  expect(prompt).toContain('次の段階に status:ready は付けない');
  expect(prompt).toContain('修正をこのPRに混ぜず');
  const first = workerPrompt({ task: { ...task, attempts: 1 }, item, repo: 'owner/repo', root: '/repo', base: 'main' });
  expect(first).not.toContain('前回の実行は完了条件を満たさず終了');
  expect(first).not.toContain('失敗したチェック:');
  // Real worlds come from the permission ledger; sample-map needs an explicit request in the issue (#1309, #1375).
  expect(first).toContain('許諾台帳（docs/world-permissions.md）に登録した作品だけを使って');
  expect(first).toContain('/repo/worlds（git管理外）');
  expect(first).toContain('台帳の「運用」の範囲');
  expect(first).toContain('依存しない汎用の形で直して');
  const sampleMapLines = first.split('。').filter(sentence => sentence.includes('sample-map'));
  expect(sampleMapLines).toHaveLength(1);
  expect(sampleMapLines[0]).toContain('Issue の本文が使うと明示したときだけ');
  // Workers leave the wait for CI to the runner (#1345).
  expect(first).toContain('CI の完了は待たないでください');
  expect(first).toContain('CI の結果を見ないと満たせない完了条件');
  expect(first).not.toContain('draft で、実行中の CI はありません');
  // Broad server test runs go to CI instead of holding this machine's lock (#1553).
  expect(first).toContain('PR に ci:full ラベルを付けてから push し、結果を待たずに');
  expect(first).toContain('docs/workflow.md「手元で流す実機テストの範囲」');
  // Tests that always fail on the base are queued by the worker that finds them (#1493).
  const always = first.split('\n').filter(line => line.includes('毎回落ちるテストなら'));
  expect(always).toHaveLength(1);
  for (const text of ['main の先端で再現を確かめた', 'status:ready・priority:high・type:bug', '<!-- agent-runner-failed-test: <テストのファイルのパス> > <テスト名> -->', 'docs/workflow.md'])
    expect(always[0]).toContain(text);
  // Quarantine goes through its own queued issue, so its PR closes an issue and merges automatically (#1554).
  const quarantine = first.split('\n').filter(line => line.includes('隔離の PR を自分で出さず'));
  expect(quarantine).toHaveLength(1);
  for (const text of ['PR を2回落とした', 'status:ready・priority:high・type:infra', 'docs/workflow.md「隔離の Issue」'])
    expect(quarantine[0]).toContain(text);
  expect(first).toContain('「毎回落ちるテスト」と「隔離の Issue」を除いて status:* を付けず');
  const finished = workerPrompt({ task, item, repo: 'owner/repo', root: '/repo', base: 'main', pr: { ...pr, mergeStateStatus: 'CLEAN', statusCheckRollup: [] } });
  expect(finished).toContain('PR #42 は draft で、実行中の CI はありません');
});

it('requires a permission mode for non-interactive Claude', () => {
  expect(() => agentArguments('claude', ['--model', 'example'])).toThrow('--permission-mode');
  expect(agentArguments('claude', ['--permission-mode', 'auto'])).toContain('stream-json');
  expect(agentArguments('claude', ['--permission-mode=acceptEdits'])).toContain('-p');
  expect(agentArguments('claude', ['--dangerously-skip-permissions'])).toContain('-p');
  expect(agentArguments('claude', ['--allowedTools', 'Read,Bash'])).toContain('-p');
});

it('builds stream-json arguments and NDJSON input for agy while rejecting conflicting flags', () => {
  const args = agentArguments('agy', ['--model', 'gemini-4-neon-high', '--dangerously-skip-permissions']);
  expect(args).toEqual(['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--model', 'gemini-4-neon-high', '--dangerously-skip-permissions']);
  expect(agentArguments('agy', ['--disable-slash-commands']).filter(arg => arg === '--disable-slash-commands')).toHaveLength(1);
  for (const bad of [['-p', 'hi'], ['--print=hi'], ['--prompt', 'hi'], ['--input-format', 'text'], ['--output-format=json']]) {
    expect(() => agentArguments('agy', bad)).toThrow('stream-json');
  }
  expect(agentInput('codex', 'hello')).toBe('hello');
  expect(agentInput('claude', 'hello')).toBe('hello');
  const agyLine = agentInput('agy', 'line1\nline2');
  expect(agyLine.endsWith('\n')).toBe(true);
  expect(JSON.parse(agyLine)).toEqual({ event: 'user', message: { content: 'line1\nline2' } });
});

it('reads quota reset times from Codex and Claude messages', () => {
  const now = new Date(2026, 10, 26, 13, 40).getTime();
  const codex = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 2:21 PM.';
  expect(limitResetAt(codex, now)).toBe(new Date(2026, 10, 26, 14, 21).getTime());
  expect(limitResetAt('try again at 1:05 PM.', now)).toBe(new Date(2026, 10, 27, 13, 5).getTime());
  expect(limitResetAt('try again at 12:30 AM', now)).toBe(new Date(2026, 10, 27, 0, 30).getTime());
  expect(limitResetAt('Claude AI usage limit reached|1795670000', now)).toBe(1795670000_000);
  expect(limitResetAt('You\'ve hit your limit · resets 3pm (Asia/Tokyo)', now)).toBe(new Date(2026, 10, 26, 15, 0).getTime());
  expect(limitResetAt('You\'ve hit your 5-hour limit · resets 3:50am (Asia/Tokyo)', now)).toBe(new Date(2026, 10, 27, 3, 50).getTime());
  expect(limitResetAt('or try again at Nov 30th, 2026 9:53 PM.', now)).toBe(new Date(2026, 10, 30, 21, 53).getTime());
  expect(limitResetAt('try again at Jan 2nd 9:05 AM', now)).toBe(new Date(2027, 0, 2, 9, 5).getTime());
  expect(limitResetAt('try again at Feb 31st, 2027 9:05 AM', now)).toBeUndefined();
  expect(limitResetAt('usage limit reached', now)).toBeUndefined();
  expect(limitResetAt('RESOURCE_EXHAUSTED: resets at 2026-12-03T16:10:44Z', now)).toBe(Date.parse('2026-12-03T16:10:44Z'));
  expect(limitResetAt('Your quota will reset after 4h59m.', now)).toBe(now + (4 * 60 + 59) * 60_000);
  expect(limitResetAt('it will fully refresh in 4 hours, 15 minutes.', now)).toBe(now + (4 * 60 + 15) * 60_000);
});

it('detects quota failures only in CLI failure events', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'je2be-agent-'));
  try {
    const log = join(dir, 'run.log');
    const write = (...events: unknown[]) => writeFile(log, events.map(event => typeof event === 'string' ? event : JSON.stringify(event)).join('\n') + '\n');
    await write({ type: 'item.completed', item: { type: 'agent_message', text: 'The usage limit docs say...' } },
      { type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'rate limit reached' } });
    expect(await usageLimit(log)).toBeUndefined();
    await write({ type: 'error', message: 'You’ve hit your usage limit. try again at 2:21 PM.' });
    expect(await usageLimit(log)).toContain('try again at 2:21 PM');
    await write({ type: 'result', is_error: true, result: 'Claude AI usage limit reached|1795670000' });
    expect(await usageLimit(log)).toContain('|1795670000');
    expect(await failedBeforeWork(log)).toBe(true);
    await write({ type: 'result', is_error: false, result: 'Done. No usage limit hit.' });
    expect(await usageLimit(log)).toBeUndefined();
    // Claude Code 2.1 (#395): the result text alone was missed; the reset time comes from rate_limit_event.
    const reset = 1795805400;
    await write({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: reset } },
      { type: 'result', is_error: true, api_error: 'usage_limit_reached', result: "You've hit your 5-hour limit · resets 3:50am (Asia/Tokyo)" });
    expect(await usageLimit(log)).toBe(`You've hit your 5-hour limit · resets 3:50am (Asia/Tokyo)|${reset}`);
    expect(limitResetAt((await usageLimit(log))!, 0)).toBe(reset * 1000);
    await write({ type: 'result', is_error: true, api_error: 'usage_limit_reached', result: 'Request refused' });
    expect(await usageLimit(log)).toBe('Request refused');
    await write({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: reset } }, { type: 'result', is_error: false, result: 'Done' });
    expect(await usageLimit(log)).toBeUndefined();
    await write('Error: rate limit reached for requests');
    expect(await usageLimit(log)).toContain('rate limit');
    // Antigravity (agy) stream-json result and tool steps.
    await write({ event: 'result', result: { status: 'ERROR', error: 'RESOURCE_EXHAUSTED: quota exceeded. Reset after 2h30m' } });
    expect(await usageLimit(log)).toContain('RESOURCE_EXHAUSTED');
    expect(await failedBeforeWork(log)).toBe(true);
    await write(
      { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command' } },
      { event: 'result', result: { status: 'ERROR', error: 'command failed' } },
    );
    expect(await failedBeforeWork(log)).toBe(false);
    await write({ event: 'result', result: { status: 'SUCCESS', response: 'quota exceeded is documented here' } });
    expect(await usageLimit(log)).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
