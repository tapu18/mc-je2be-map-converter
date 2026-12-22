import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildBoard, parseOwnerAnswers, readRunnerHold, runnerHoldHeading, sectionFirstLine } from './decisions-board.ts';
import type { BoardIssue } from './decisions-board.ts';

const issue = (number: number, labels: string[], body = '', title = `Issue ${number}`): BoardIssue =>
  ({ number, title, body, labels: labels.map(name => ({ name })), comments: [] });

describe('decisions board', () => {
  it('reads the first line of a section and stops at the next heading', () => {
    const body = '## 問い\n\n- 範囲をどうするか\n\n## 推奨\n案2\n## 空\n\n## 次\nx';
    expect(sectionFirstLine(body, '問い')).toBe('範囲をどうするか');
    expect(sectionFirstLine(body, '推奨')).toBe('案2');
    expect(sectionFirstLine(body, '空')).toBeUndefined();
    expect(sectionFirstLine(body, 'なし')).toBeUndefined();
  });

  it('separates decidable decisions, owner tasks and decisions waiting on open research', () => {
    const board = buildBoard([
      issue(10, ['needs-approval'], '## 問い\nA にするか\n## 推奨\nA'),
      issue(11, ['needs-approval'], '## 問い\n調査待ちの問い\n\nDepends on: #20, #99'),
      issue(12, ['owner-task'], 'Depends on: #10', 'プレイ確認'),
      issue(20, ['status:ready']),
      issue(30, ['status:blocked'], 'Depends on: #10'),
      issue(31, ['status:blocked'], 'Depends on: #10, #11'),
      issue(40, ['owner-inbox', 'needs-approval']),
    ], '2026-11-23T00:00:00Z');
    const [ready, tasks, waiting] = board.split(/^## \d\. /m).slice(1);
    expect(ready).toContain('| #10 | A にするか | A | #12 #30 #31 |');
    expect(ready).not.toContain('#11 |');
    expect(tasks).toContain('| #12 | プレイ確認 | #10 |');
    // #99 は閉じている（一覧にない）ので待ちに数えない
    expect(waiting).toContain('| #11 | 調査待ちの問い | #20 |');
    expect(board).not.toContain('#40 |');
  });

  it('orders decisions by how many open issues they block and marks a missing recommendation', () => {
    const board = buildBoard([
      issue(1, ['needs-approval']),
      issue(2, ['needs-approval'], '', 'タイトル | 縦棒'),
      issue(3, [], 'Depends on: #2'),
    ], 'now');
    expect(board.indexOf('| #2 |')).toBeLessThan(board.indexOf('| #1 |'));
    expect(board).toContain('| #2 | タイトル \\| 縦棒 | （未記入） | #3 |');
  });

  it('generates an empty answer column and explains direct editing', () => {
    const board = buildBoard([issue(10, ['needs-approval'])], 'now');
    expect(board).toContain('| Issue | 問い | PM の推奨 | 止めている Issue | 所有者の回答 |');
    expect(board).toContain('| --- | --- | --- | --- | --- |');
    expect(board).toContain('| #10 | Issue 10 | （未記入） | — |  |');
    expect(board).toContain('「所有者の回答」欄を直接編集して埋める');
    expect(board).toContain('「所有者の回答」欄以外は自動更新で上書き');
    expect(parseOwnerAnswers(board).size).toBe(0);
  });

  it('preserves nonempty answers by issue number when order and generated columns change', () => {
    const previous = buildBoard([
      issue(10, ['needs-approval']), issue(11, ['needs-approval']),
    ], 'old').replace('| — |  |', '| — | 案2。ただし条件あり |');
    const board = buildBoard([
      issue(10, ['needs-approval'], '## 問い\n新しい問い'),
      issue(11, ['needs-approval']), issue(12, [], 'Depends on: #11'),
    ], 'new', previous);
    expect(board.indexOf('| #11 |')).toBeLessThan(board.indexOf('| #10 |'));
    expect(board).toContain('| #10 | 新しい問い | （未記入） | — | 案2。ただし条件あり |');
    expect(parseOwnerAnswers(board)).toEqual(new Map([[10, '案2。ただし条件あり']]));
    expect(buildBoard([
      issue(10, ['needs-approval'], '## 問い\n新しい問い'),
      issue(11, ['needs-approval']), issue(12, [], 'Depends on: #11'),
    ], 'new', board)).toBe(board);
  });

  it('preserves Markdown, escaped pipes and HTML line breaks across repeated updates', () => {
    const open = [issue(10, ['needs-approval'], '## 問い\nA | B\n## 推奨\nA | B')];
    const answer = String.raw`**案1**: A \| B<br>条件を残す<br />次の行`;
    const previous = buildBoard(open, 'now').replace('| — |  |', `| — | ${answer} |`);
    expect(parseOwnerAnswers(previous).get(10)).toBe(answer);
    expect(buildBoard(open, 'now', previous)).toBe(previous);
  });

  it('escapes raw pipes and converts raw newlines to table line breaks without losing the answer', () => {
    const open = [issue(10, ['needs-approval']), issue(11, ['needs-approval'])];
    const previous = buildBoard(open, 'now').replace('| — |  |', '| — | A | B\n条件あり |');
    const board = buildBoard(open, 'now', previous);
    expect(board).toContain(String.raw`| #10 | Issue 10 | （未記入） | — | A \| B<br>条件あり |`);
    expect(board).toContain('| #11 | Issue 11 | （未記入） | — |  |');
    expect(buildBoard(open, 'now', board)).toBe(board);
  });

  it('drops answers for closed decisions and decisions no longer needing approval', () => {
    const previous = buildBoard([
      issue(10, ['needs-approval']), issue(11, ['needs-approval']), issue(12, ['needs-approval']),
    ], 'old').replaceAll('| — |  |', '| — | 案1 |');
    const board = buildBoard([issue(11, []), issue(12, ['needs-approval'])], 'new', previous);
    expect(board).not.toContain('| #10 |');
    expect(board).not.toContain('| #11 |');
    expect(parseOwnerAnswers(board)).toEqual(new Map([[12, '案1']]));
  });

  it('accepts a legacy board without answers and ignores other sections', () => {
    const legacy = '## 1. 判断できるもの\n| Issue | 問い | PM の推奨 | 止めている Issue |\n| #10 | 問い | 案1 | #20 |';
    expect(parseOwnerAnswers(legacy).size).toBe(0);
    const other = buildBoard([issue(10, ['needs-approval'])], 'old') +
      '\n## 4. 別の表\n| Issue | 問い | PM の推奨 | 止めている Issue | 所有者の回答 |\n| #10 | x | y | z | 別の回答 |';
    expect(parseOwnerAnswers(other).size).toBe(0);
    expect(buildBoard([issue(10, ['needs-approval'])], 'now', legacy))
      .toContain('| #10 | Issue 10 | （未記入） | — |  |');
  });

  it('lists worker waits with an active claim and only Blocked lines under owner tasks', () => {
    const body = '作業概要\nBlocked: 実クライアントでの確認結果待ち';
    const blocked = ['status:blocked'];
    const comment = (body: string) => ({ body, author: { login: 'tapu18' }, viewerDidAuthor: true });
    const claim = comment('claim: worker');
    const board = buildBoard([
      { ...issue(10, blocked, body), comments: [claim] },
      issue(11, blocked, body),
      { ...issue(12, blocked, body), comments: [claim, comment('claim-cancelled: worker')] },
      { ...issue(13, blocked, `${body}\nDepends on: #20`), comments: [claim] },
      { ...issue(14, [...blocked, 'needs-approval'], body), comments: [claim] },
      { ...issue(15, blocked), comments: [claim] },
      { ...issue(16, [...blocked, 'status:paused'], body), comments: [claim] },
      // #1070: 閉じた依存先の Depends on: 行が残っていても、Blocked: 保留なら載せる。
      { ...issue(17, blocked, `${body}\nDepends on: #99`), comments: [claim] },
      // #1070: status:in-progress を残したまま status:blocked を足した worker の保留も載せる。
      { ...issue(18, [...blocked, 'status:in-progress'], body), comments: [claim] },
      { ...issue(19, [...blocked, 'status:in-progress'], `${body}\nDepends on: #20`), comments: [claim] },
      { ...issue(21, [...blocked, 'status:in-progress', 'needs-approval'], body), comments: [claim] },
      issue(20, ['status:ready']),
    ], 'now');
    const [, tasks] = board.split(/^## \d\. /m).slice(1);
    expect(tasks).toContain('所有者の作業（3件）');
    expect(tasks).toContain('| #10 | Issue 10 | 実クライアントでの確認結果待ち |');
    expect(tasks).toContain('| #17 | Issue 17 | 実クライアントでの確認結果待ち |');
    expect(tasks).toContain('| #18 | Issue 18 | 実クライアントでの確認結果待ち |');
  });

  describe('runner self-update hold (#614)', () => {
    const withState = (content: string | undefined, test: (path: string) => void) => {
      const dir = mkdtempSync(join(tmpdir(), 'je2be-board-'));
      try {
        const path = join(dir, 'state.json');
        if (content !== undefined) writeFileSync(path, content);
        test(path);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    };
    const held = JSON.stringify({ selfUpdate: { at: Date.UTC(2026, 11, 3), base: 'main', blocked: ['package-lock.json が変わっている（npm ci が要る）'] } });

    it('ignores a missing, broken or resolved state file', () => {
      withState(undefined, path => { expect(readRunnerHold(path)).toBeUndefined(); });
      withState('{', path => { expect(readRunnerHold(path)).toBeUndefined(); });
      withState('{"tasks":[]}', path => { expect(readRunnerHold(path)).toBeUndefined(); });
      // A successful swap records from/to without blocked.
      withState(JSON.stringify({ selfUpdate: { at: 1, from: ['a'], to: ['b'] } }), path => { expect(readRunnerHold(path)).toBeUndefined(); });
    });

    it('shows the reason and recovery steps at the top while held, once, and drops them when resolved', () => {
      withState(held, path => {
        const hold = readRunnerHold(path);
        const board = buildBoard([issue(10, ['needs-approval'])], 'now', '', hold);
        expect(board.split(runnerHoldHeading)).toHaveLength(2);
        expect(board.indexOf(runnerHoldHeading)).toBeLessThan(board.indexOf('## 1. '));
        expect(board).toContain('2026-12-03T00:00:00Z 時点');
        expect(board).toContain('> 理由：package-lock.json が変わっている（npm ci が要る）');
        expect(board).toContain('> 1. 管理プログラムを止める（Ctrl+C）。root の checkout で `git pull --ff-only && npm ci` を実行する');
        expect(board).toContain('> 2. `npm run agents` で管理プログラムを起動し直す');
        // Regenerating from the previous body (with the notice) does not duplicate it.
        const again = buildBoard([issue(10, ['needs-approval'])], 'later', board, hold);
        expect(again.split(runnerHoldHeading)).toHaveLength(2);
        // After the hold is resolved, the next update removes the notice.
        const resolved = buildBoard([issue(10, ['needs-approval'])], 'later', again, undefined);
        expect(resolved).not.toContain(runnerHoldHeading);
        expect(resolved).toBe(buildBoard([issue(10, ['needs-approval'])], 'later'));
      });
    });

    it('does not bother the owner with holds that clear by themselves', () => {
      const board = buildBoard([], 'now', '', { at: 0, blocked: ['CLI が実行中: #7 の worker'] });
      expect(board).not.toContain(runnerHoldHeading);
    });
  });
});
