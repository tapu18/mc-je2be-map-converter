import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ServerProcess } from "./process.ts";

// 開くのを非同期にすると、起動に失敗した直後にディレクトリを消す呼び出し元と競合し、未処理の ENOENT になる
it("opens the log before the caller can remove its directory (#1093)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-process-"));
  const logFile = join(dir, "last.log");
  let opened: boolean;
  let proc: ServerProcess;
  try {
    proc = new ServerProcess(process.execPath, ["-e", "console.log('hello')"], { cwd: tmpdir(), logFile });
    opened = existsSync(logFile);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  expect(await proc.exited).toBe(0);
  expect(proc.lines).toEqual(["hello"]);
  expect(opened).toBe(true);
});

it("writes the process output to the log file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-process-"));
  try {
    const logFile = join(dir, "last.log");
    const proc = new ServerProcess(process.execPath, ["-e", "console.log('out'); console.error('err')"], { cwd: dir, logFile });
    await proc.exited;
    await expect.poll(() => readFileSync(logFile, "utf8").split("\n").sort()).toEqual(["", "err", "out"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
