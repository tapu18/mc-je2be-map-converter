import { readFile } from 'node:fs/promises';
import { command } from './process.ts';
import { checkoutBlockers, codeWarning, formatSteps, recoverySteps, runningClis, SUPERVISED_ENV } from './self-update.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { Store } from './state.ts';

/** Hashes of the runner's own code at a ref: the entry point and everything under tools/agent-runner/. */
export async function codeAt(ref: string, { root, signal }: Pick<Context, 'root' | 'signal'>): Promise<string[]> {
  return (await command('git', ['rev-parse', `${ref}:tools/agent-runner.ts`, `${ref}:tools/agent-runner`], { cwd: root, signal })).trim().split('\n');
}

/**
 * 'restart': the checkout was fast-forwarded and this process must exit. 'waiting': only running CLIs are in
 * the way, so holding new launches lets the update through. 'blocked': someone has to act first.
 */
export function createSelfUpdate(context: Context, { git }: GitHub, { state, save }: Store, startupCode: string[], lockPath: string) {
  const { config, log } = context;
  /** `busy` counts this process's workers, including those only recording their result after the CLI exited. */
  return async (busy = 0): Promise<'restart' | 'waiting' | 'blocked'> => {
    const blocked: string[] = [];
    if (!config.selfUpdate) blocked.push('設定 selfUpdate が false');
    if (!process.env[SUPERVISED_ENV]) blocked.push('npm run agents（監視プロセス）を通さずに起動している');
    const holder = JSON.parse(await readFile(lockPath, 'utf8').catch(() => '{}')) as { pid?: number };
    if (holder.pid !== process.pid) blocked.push(`ロックの持ち主が自分ではない（pid ${holder.pid ?? '不明'}）`);
    const running = runningClis(state);
    if (running.length || busy) blocked.push(`CLI が実行中: ${running.join('、') || 'worker の結果を記録中'}`);
    blocked.push(...await checkoutBlockers(git, config.base));
    if (!blocked.length) {
      try {
        await git(['merge', '--ff-only', `origin/${config.base}`]);
        // Once HEAD moved, the code on disk is no longer what runs: restart even if origin moved again meanwhile.
        const now = await codeAt('HEAD', context);
        if (now.every((hash, index) => hash === startupCode[index])) blocked.push('fast-forward 後も checkout のコードが変わらない');
        else {
          state.selfUpdate = { at: Date.now(), from: startupCode, to: now };
          delete state.codeWarning;
          await save();
          log(`管理プログラムのコードを origin/${config.base} に進めました。新しいコードで起動し直すため終了します`);
          return 'restart';
        }
      } catch (error) { blocked.push(`fast-forward に失敗: ${String(error).split('\n')[0]}`); }
    }
    state.selfUpdate = { at: Date.now(), base: config.base, blocked };
    state.codeWarning = codeWarning(config.base, blocked);
    log(`管理プログラムのコードが origin/${config.base} で更新されたが、入れ替えを見送ります: ${blocked.join('、')}` +
      `。復旧手順: ${formatSteps(recoverySteps(config.base, blocked).steps)}`);
    return blocked.every(reason => reason.startsWith('CLI が実行中')) ? 'waiting' : 'blocked';
  };
}
