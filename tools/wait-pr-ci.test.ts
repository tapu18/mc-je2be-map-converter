import { expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

it.each(['manual', 'fallback', 'failure', 'changed', 'no-checks', 'normal', 'old-cancelled', 'latest-cancelled', 'latest-failure', 'latest-pending', 'servers-skipped'])(
  'wait-pr-ci checks current pull_request CI: %s', async mode => {
    const root = await mkdtemp(join(tmpdir(), 'wait-pr-ci-'));
    try {
      const calls = join(root, 'calls');
      await writeFile(join(root, 'gh'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const { appendFileSync, readFileSync } = await import('node:fs');
appendFileSync(process.env.CALLS, JSON.stringify(args) + '\\n');
const mode = process.env.MODE;
if (args[0] === 'repo') console.log('owner/repo');
else if (args[0] === 'pr') {
  if (args.includes('statusCheckRollup')) {
    const old = {name:'check', workflowName:'CI', status:'COMPLETED', conclusion: mode === 'old-cancelled' ? 'CANCELLED' : 'SUCCESS', startedAt:'2026-12-04T01:00:00Z'};
    const current = {...old, startedAt:'2026-12-04T02:00:00Z', conclusion: mode === 'latest-cancelled' ? 'CANCELLED' : mode === 'latest-failure' ? 'FAILURE' : 'SUCCESS', status: mode === 'latest-pending' ? 'IN_PROGRESS' : 'COMPLETED'};
    // 実機テストを省いた実行（#1330）: 実機ジョブは skipped、servers / result は成功
    const skipped = mode === 'servers-skipped' ? [{...current, name:'servers / \${{ matrix.name }}', conclusion:'SKIPPED'}, {...current, name:'servers / result'}] : [];
    console.log(JSON.stringify({statusCheckRollup: mode === 'no-checks' ? [] : [current, old, ...skipped]}));
  }
  else console.log(mode === 'changed' && readFileSync(process.env.CALLS, 'utf8').includes('watch') ? 'new' : 'abc');
} else if (args[0] === 'api') {
  if (mode !== 'manual') console.log('42');
} else if (args[1] === 'list') {
  if (mode !== 'fallback' && (mode !== 'manual' || !args.includes('pull_request'))) console.log('42');
} else if (args[1] === 'watch' && mode === 'failure') process.exit(1);
`, { mode: 0o755 });
      const result = await promisify(execFile)('bash', [resolve('tools/wait-pr-ci.sh'), '9', '2'], {
        env: { ...process.env, PATH: root + ':' + process.env.PATH, CALLS: calls, MODE: mode },
      }).then(r => ({ ...r, code: 0 }), e => ({ ...e, code: e.code }));
      expect(result.code).toBe(['normal', 'fallback', 'old-cancelled', 'servers-skipped'].includes(mode) ? 0 : 1);
      const log = await (await import('node:fs/promises')).readFile(calls, 'utf8');
      expect(log).toContain('pull_request');
      expect(log).toContain('ci.yml');
      if (mode === 'manual') expect(log).not.toContain('watch');
      if (mode === 'fallback') expect(log).toContain('head_sha=abc');
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 10_000,
);
