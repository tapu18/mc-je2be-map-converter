import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { formatTestError, type RetryEntry } from "./vitest-retry-reporter.ts";

const vitestBin = fileURLToPath(new URL("../../../node_modules/vitest/vitest.mjs", import.meta.url));
const reporterUrl = new URL("./vitest-retry-reporter.ts", import.meta.url).href;

describe("formatTestError", () => {
  test("メッセージと差分の先頭、発生箇所を残す", () => {
    const text = formatTestError({
      name: "AssertionError",
      message: "expected 1 to be 2",
      diff: "- Expected\n+ Received\n\n- 2\n+ 1",
      stacks: [{ file: "/w/packages/a/src/x.servers.test.ts", line: 3, column: 38 }],
    }, "/w");
    expect(text).toBe("AssertionError: expected 1 to be 2\n- Expected\n+ Received\n\n- 2\n+ 1\n    at packages/a/src/x.servers.test.ts:3:38");
  });

  test("長いメッセージは先頭の行だけにする", () => {
    const message = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");
    const text = formatTestError({ name: "Error", message, stack: `Error: x\n    at run (/w/a.ts:1:2)` }, "/w");
    expect(text.split("\n")).toEqual([
      "Error: line 0", ...Array.from({ length: 7 }, (_, i) => `line ${i + 1}`), "…（ほか 12 行）", "    at run (/w/a.ts:1:2)",
    ]);
  });
});

describe("retryReporter", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-retry-reporter-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // 1回目だけ失敗して2回目に通るテストを実際の Vitest で流す
  test("再試行で通ったケースの初回のエラーを test-retries.jsonl とログに残す", () => {
    writeFileSync(join(dir, "flaky.test.ts"), [
      `import { expect, test } from "vitest";`,
      `let attempt = 0;`,
      `test("1回目だけ失敗する", () => {`,
      `  attempt++;`,
      `  expect(attempt, "初回の失敗").toBe(2);`,
      `});`,
      `test("初回から通る", () => {});`,
    ].join("\n"));
    const report = join(dir, "test-retries.jsonl");
    writeFileSync(join(dir, "vitest.config.ts"), [
      `import { retryReporter } from ${JSON.stringify(reporterUrl)};`,
      `export default { test: { include: ["flaky.test.ts"], retry: 1, reporters: ["default", retryReporter({ reportPath: ${JSON.stringify(report)}, githubActions: true })] } };`,
    ].join("\n"));
    const result = spawnSync(process.execPath, [vitestBin, "run", "--config", pathToFileURL(join(dir, "vitest.config.ts")).pathname, "--root", dir], {
      cwd: dir, encoding: "utf8", env: { ...process.env, CI: "true" },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);

    const entries = readFileSync(report, "utf8").trim().split("\n").map((line) => JSON.parse(line) as RetryEntry);
    expect(entries).toHaveLength(1);
    const entry = entries[0]!;
    expect(entry).toMatchObject({ file: "flaky.test.ts", test: "1回目だけ失敗する", retries: 1, result: "passed" });
    expect(entry.errors).toHaveLength(1);
    expect(entry.errors[0]).toMatch(/^AssertionError: 初回の失敗: expected 1 to be 2/);
    expect(entry.errors[0]).toContain("at flaky.test.ts:5:");

    expect(result.stderr).toContain("再試行で成功: flaky.test.ts > 1回目だけ失敗する (1回)\n失敗した試行のエラー 1:\nAssertionError: 初回の失敗: expected 1 to be 2");
    const annotation = result.stdout.split("\n").find((line) => line.startsWith("::warning "));
    expect(annotation).toMatch(/^::warning file=flaky\.test\.ts,title=Vitest retry passed::再試行で成功: .*%0A失敗した試行のエラー 1:%0AAssertionError: 初回の失敗/);
    expect(annotation).toContain("at flaky.test.ts:5:");
  }, 60_000);
});
