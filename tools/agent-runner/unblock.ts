import { dependencies, hasLabel, isDependencyBlocked, ownerDependenciesMarker } from './policy.ts';
import type { Issue } from './policy.ts';
import type { Context } from './context.ts';
import type { GitHub } from './github.ts';
import type { State } from './state.ts';

/** Makes unclaimed blocked issues ready once their dependencies close; owner tasks only get a notice. */
export async function unblockUnclaimed({ config, log }: Pick<Context, 'config' | 'log'>, github: GitHub, state: Pick<State, 'tasks'>): Promise<void> {
  const { api, claimsOf, comment, gh, hasMarker, issue } = github;
  const pages = await api<(Pick<Issue, 'number' | 'labels'> & { body: string | null; pull_request?: unknown })[][]>(
    `repos/${config.repo}/issues?state=open&labels=status%3Ablocked&per_page=100`, '--paginate', '--slurp');
  const managed = new Set(state.tasks.filter(task => task.phase !== 'done').map(task => task.issue));
  const closed = new Map<number, boolean>();
  const marker = '<!-- agent-runner-dependencies-closed -->';
  for (const candidate of pages.flat()) {
    if (candidate.pull_request || !candidate.body || managed.has(candidate.number) || !isDependencyBlocked(candidate)) continue;
    const deps = dependencies(candidate.body);
    if (!deps.length) continue;
    try {
      for (const number of deps) {
        if (!closed.has(number)) closed.set(number, (await issue(number)).state === 'CLOSED');
        if (!closed.get(number)) break;
      }
      if (!deps.every(number => closed.get(number))) continue;
      const fresh = await issue(candidate.number);
      if (fresh.state !== 'OPEN' || fresh.body !== candidate.body ||
          !isDependencyBlocked(fresh) || (await claimsOf(fresh)).length) continue;
      if (hasLabel(fresh, 'owner-task')) {
        const ownerMarker = ownerDependenciesMarker(deps);
        if (!await hasMarker(fresh, ownerMarker))
          await comment(fresh.number, `${ownerMarker}\n依存先（${deps.map(n => `#${n}`).join('、')}）がすべて閉じました。所有者の作業として確認してください。`);
        continue;
      }
      // Leave a notice before editing labels so retries after a failed edit reuse it.
      if (!await hasMarker(fresh, marker))
        await comment(fresh.number, `${marker}\n依存先（${deps.map(n => `#${n}`).join('、')}）がすべて閉じたため、管理プログラムがこの Issue を status:ready に変更します。`);
      await gh(['issue', 'edit', String(fresh.number), '--add-label', 'status:ready', '--remove-label', 'status:blocked']);
      log(`#${fresh.number} 依存完了のため status:ready に変更しました`);
    } catch (error) {
      log(`#${candidate.number} の依存による保留解除を保留: ${String(error)}`);
    }
  }
}
