// #716: Vitest がテストを時間切れで打ち切っても、setupFiles の回収で再試行と後続のテストがロックを取り直せる。
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const here = import.meta.dirname;
const root = resolve(here, "../../..");

function runFixture(setup: boolean): { status: number | null; output: string; pids: number[] } {
  const dir = mkdtempSync(join(tmpdir(), "je2be-cleanup-"));
  const lockDir = mkdtempSync(join(tmpdir(), "je2be-cleanup-lock-"));
  const pidFile = join(dir, "pids.txt");
  writeFileSync(join(dir, "vitest.config.ts"), `export default { test: {
    include: ["fixture.test.ts"], retry: 1, testTimeout: 1000,
    setupFiles: ${JSON.stringify(setup ? [join(here, "vitest-server-cleanup.ts")] : [])},
  } };\n`);
  writeFileSync(join(dir, "fixture.test.ts"), `
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { expect, it } from "vitest";
import { DirLock } from ${JSON.stringify(join(here, "resources.ts"))};

// JavaServer.start と同じく、ロックを取り、子プロセスを結び付けて、終わらない起動待ちに入る
async function startHangingServer(): Promise<void> {
  const lock = new DirLock(${JSON.stringify(lockDir)});
  lock.acquire();
  const proc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  appendFileSync(${JSON.stringify(pidFile)}, proc.pid + "\\n");
  lock.track({ kill: () => proc.kill("SIGKILL"), exited: new Promise((r) => proc.on("exit", r)) });
  await new Promise(() => undefined);
}

it("times out while its server is starting", startHangingServer);
it("acquires the same directory afterwards", () => {
  const lock = new DirLock(${JSON.stringify(lockDir)});
  lock.acquire();
  lock.release();
  expect(true).toBe(true);
});
`);
  const result = spawnSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "run", "--root", dir, "--config", join(dir, "vitest.config.ts")], {
    encoding: "utf8", cwd: root, env: { ...process.env, CI: "1", NO_COLOR: "1" }, timeout: 60_000,
  });
  const pids = readFileSync(pidFile, "utf8").trim().split("\n").map(Number);
  return { status: result.status, output: result.stdout + result.stderr, pids };
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

describe("vitest-server-cleanup", () => {
  it("reclaims a timed-out test's server so the retry and later tests do not hit the lock (#716)", () => {
    const { output, pids } = runFixture(true);
    // 初回と再試行の両方が起動待ちまで進む（再試行がロック衝突で即死しない）
    expect(pids).toHaveLength(2);
    expect(output).not.toMatch(/使用中/);
    expect(output).toMatch(/Test timed out in 1000ms/);
    expect(output).toMatch(/acquires the same directory afterwards/);
    expect(output).toMatch(/1 failed \| 1 passed/);
    for (const pid of pids) expect(alive(pid), `pid ${pid}`).toBe(false);
  }, 60_000);

  it("fails with the lock conflict without the setup file", () => {
    const { output, pids } = runFixture(false);
    try {
      expect(pids).toHaveLength(1);
      expect(output).toMatch(/使用中/);
    } finally {
      for (const pid of pids) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  }, 60_000);
});
