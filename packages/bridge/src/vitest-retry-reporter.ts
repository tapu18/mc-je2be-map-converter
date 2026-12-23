// 実サーバーテストの再試行を記録する Vitest レポーター（vitest.servers.config.ts）。
// 再試行で通ったケースは default レポーターが初回のエラーを表示しないため、失敗した試行のエラーを
// test-retries.jsonl とログに残す（#1159）。Vitest 5.1.0 では再試行で passed になっても
// test.result().errors に失敗した試行のエラーが残る（vitest-retry-reporter.test.ts で確認）。
import { appendFileSync } from "node:fs";
import { relative } from "node:path";
import type { Reporter, TestCase } from "vitest/node";

export interface RetryEntry {
  file: string;
  test: string;
  retries: number;
  result: string;
  /** 失敗した試行のエラー。1件ごとに「名前: メッセージ（発生箇所）」を先頭数行に整形する */
  errors: string[];
}

interface ErrorLike {
  name?: string;
  message?: string;
  diff?: string;
  stack?: string;
  stacks?: { file: string; line: number; column: number }[];
}

const MAX_LINES = 8;
const MAX_LINE_LENGTH = 300;

function clip(lines: string[]): string[] {
  const out = lines.slice(0, MAX_LINES).map((line) => line.length > MAX_LINE_LENGTH ? line.slice(0, MAX_LINE_LENGTH) + "…" : line);
  if (lines.length > MAX_LINES) out.push(`…（ほか ${lines.length - MAX_LINES} 行）`);
  return out;
}

function location(error: ErrorLike, root: string): string | undefined {
  const frame = error.stacks?.[0];
  if (frame) return `${relative(root, frame.file)}:${frame.line}:${frame.column}`;
  // stacks がないときはスタックの先頭のフレームを使う
  return error.stack?.split("\n").find((line) => /^\s+at /.test(line))?.trim().replace(/^at /, "");
}

/** 1件のエラーを、メッセージ・差分の先頭と発生箇所に整形する */
export function formatTestError(error: ErrorLike, root = process.cwd()): string {
  const head = `${error.name ?? "Error"}: ${error.message ?? ""}`;
  const lines = clip([...head.split("\n"), ...(error.diff ? error.diff.split("\n") : [])]);
  const at = location(error, root);
  if (at) lines.push(`    at ${at}`);
  return lines.join("\n");
}

/** GitHub Actions のワークフローコマンドの値を符号化する */
function escapeData(value: string): string {
  return value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeProperty(value: string): string {
  return escapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

export function retryEntry(test: TestCase, root = process.cwd()): RetryEntry | undefined {
  const retries = test.diagnostic()?.retryCount ?? 0;
  if (!retries) return undefined;
  const result = test.result();
  const errors = (result.errors ?? []).map((error) => formatTestError(error as ErrorLike, root));
  return { file: test.module.relativeModuleId, test: test.fullName, retries, result: result.state, errors };
}

export interface RetryReporterOptions {
  /** test-retries.jsonl の出力先 */
  reportPath: string;
  /** GitHub Actions の注釈（::warning::）を出す。既定は GITHUB_ACTIONS=true のとき */
  githubActions?: boolean;
  root?: string;
  warn?: (message: string) => void;
  /** 注釈の出力先。GitHub Actions は標準出力のワークフローコマンドを読む */
  annotate?: (line: string) => void;
}

export function retryReporter(options: RetryReporterOptions): Reporter {
  const githubActions = options.githubActions ?? process.env.GITHUB_ACTIONS === "true";
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const annotate = options.annotate ?? ((line: string) => process.stdout.write(line + "\n"));
  return {
    onTestCaseResult(test) {
      const entry = retryEntry(test, options.root);
      if (!entry) return;
      appendFileSync(options.reportPath, JSON.stringify(entry) + "\n");
      if (entry.result !== "passed") return; // 失敗は default レポーターがエラーを表示する
      const summary = `再試行で成功: ${entry.file} > ${entry.test} (${entry.retries}回)`;
      const detail = entry.errors.map((error, i) => `失敗した試行のエラー ${i + 1}:\n${error}`).join("\n");
      const message = detail ? `${summary}\n${detail}` : summary;
      warn(message);
      if (githubActions) {
        const props = `file=${escapeProperty(entry.file)},title=${escapeProperty("Vitest retry passed")}`;
        annotate(`::warning ${props}::${escapeData(message)}`);
      }
    },
  };
}
