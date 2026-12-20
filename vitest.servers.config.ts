import { appendFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const retryReport = process.env.JE2BE_RETRY_REPORT;

// 実サーバー（Java版サーバー、BDS）を起動するテスト。サーバーは同じディレクトリを使うため直列に実行する。
export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.servers.test.ts", "poc/**/*.servers.test.ts"],
    fileParallelism: false,
    // 同じマシンの別の worktree のテストとも同時に動かさない（#1146）
    globalSetup: ["packages/bridge/src/server-test-lock.ts"],
    // テストの打ち切り後に残ったサーバーとロックを回収する（#716）
    setupFiles: ["packages/bridge/src/vitest-server-cleanup.ts"],
    // 開発・検証用の自動同意（所有者が承認済み、CLAUDE.md）。利用者向けの setup:converter は明示の同意を求める（#731）
    env: { JE2BE_ACCEPT_MOJANG_EULA: "1" },
    testTimeout: 300_000,
    hookTimeout: 300_000,
    retry: retryReport ? 1 : 0,
    reporters: retryReport ? ["default", {
      onTestCaseResult(test) {
        const retries = test.diagnostic()?.retryCount ?? 0;
        if (!retries) return;
        const entry = { file: test.module.relativeModuleId, test: test.fullName, retries, result: test.result().state };
        appendFileSync(retryReport, JSON.stringify(entry) + "\n");
        if (entry.result === "passed") console.warn(`再試行で成功: ${entry.file} > ${entry.test} (${retries}回)`);
      },
    }] : ["default"],
  },
});
