import { describe, expect, it } from 'vitest';
import { codeWarning, recoverySteps } from './self-update.ts';

describe('self-update recovery steps (#614)', () => {
  it('tells the owner to pull, npm ci and restart when package-lock.json changed', () => {
    const { steps, ownerAction } = recoverySteps('main', ['package-lock.json が変わっている（npm ci が要る）']);
    expect(ownerAction).toBe(true);
    expect(steps).toEqual([
      '管理プログラムを止める（Ctrl+C）。root の checkout で `git pull --ff-only && npm ci` を実行する',
      '`npm run agents` で管理プログラムを起動し直す',
    ]);
  });

  it('gives restart without npm ci when the runner is unsupervised or disabled', () => {
    for (const reason of ['設定 selfUpdate が false', 'npm run agents（監視プロセス）を通さずに起動している']) {
      const { steps } = recoverySteps('main', [reason]);
      expect(steps[0]).toContain('`git pull --ff-only`');
      expect(steps.join()).not.toContain('npm ci');
      expect(steps.at(-1)).toContain('`npm run agents`');
    }
  });

  it('fixes the checkout first and says no restart is needed when only the checkout blocks', () => {
    const { steps, ownerAction } = recoverySteps('dev', ['checkout が dev ではなく topic にいる', 'checkout に未コミットの変更がある']);
    expect(ownerAction).toBe(true);
    expect(steps[0]).toContain('`git switch dev`');
    expect(steps[1]).toContain('`git status`');
    expect(steps.at(-1)).toContain('再起動は不要');
  });

  it('needs no owner action while only a CLI is running', () => {
    const { steps, ownerAction } = recoverySteps('main', ['CLI が実行中: #7 の worker']);
    expect(ownerAction).toBe(false);
    expect(steps).toEqual(['実行中の CLI の終了を待つ（操作は不要）']);
  });

  it('puts numbered steps into the PM warning and keeps the existing instructions', () => {
    const warning = codeWarning('main', ['package-lock.json が変わっている（npm ci が要る）']);
    expect(warning).toContain('復旧手順: 1. 管理プログラムを止める');
    expect(warning).toContain('2. `npm run agents`');
    expect(warning).toContain('巡回を中止する指示ではない');
    expect(warning).toContain('自動の npm install / npm ci は行わない');
  });
});
