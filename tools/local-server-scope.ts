// 手元の実サーバーテストが広すぎるときに ci:full を案内する Vitest レポーター（vitest.servers.config.ts、#1553）。止めはしない。
import { relative } from "node:path";
import type { Reporter } from "vitest/node";
import { loadPlaytestScenarios, loadScenarios, selectScenarios } from "../packages/bridge/src/scenario/load.ts";
import { GROUPS } from "./server-test-groups.ts";
import { estimateSeconds, fullLabel } from "./server-test-plan.ts";

/** 手元の 1 回の実行の目安（docs/workflow.md「手元で流す実機テストの範囲」）。見積もりは CI の実測の表による */
export const localBudgetSeconds = 10 * 60;

/** 目安を超えるときの案内。files はリポジトリからの相対パス */
export function localScopeWarning(files: string[], env: NodeJS.ProcessEnv = process.env): string | undefined {
  const { selected, skipJava } = files.includes(GROUPS.scenarios![0]!) ? selectScenarios(loadScenarios(), env) : { selected: [], skipJava: [] };
  const playtests: string[] = !files.includes(GROUPS.playtest![0]!) ? []
    : env.JE2BE_PLAYTEST_IDS ? JSON.parse(env.JE2BE_PLAYTEST_IDS) : loadPlaytestScenarios().map(({ id }) => id);
  const seconds = estimateSeconds({ name: "local", group: "local", files, scenarios: selected.map(({ id }) => id), skipJava: [...skipJava], playtests, quarantine: false });
  if (seconds <= localBudgetSeconds) return undefined;
  return `この実行の見積もりは約 ${Math.round(seconds / 60)} 分（${files.length} ファイル、シナリオ ${selected.length} 件、ボタン操作 ${playtests.length} 件）で、`
    + `手元の目安の ${localBudgetSeconds / 60} 分を超えます。実行中は同じマシンのほかの worker の実サーバーテストが待ちます。`
    + `広い範囲は PR に ${fullLabel} ラベルを付けて push し、CI で確かめてください（docs/workflow.md「手元で流す実機テストの範囲」）。`;
}

export function localScopeReporter(warn: (message: string) => void = console.warn): Reporter {
  return {
    // ロックを待つ globalSetup より先に呼ばれる
    onTestRunStart(specifications) {
      // テスト名で絞った実行は見積もれない
      if (specifications.some(({ testNamePattern, project }) => testNamePattern ?? project.config.testNamePattern)) return;
      const message = localScopeWarning(specifications.map(({ moduleId, project }) => relative(project.config.root, moduleId)));
      if (message) warn(message);
    },
  };
}
