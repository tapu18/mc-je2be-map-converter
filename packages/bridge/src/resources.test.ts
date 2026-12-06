import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DirLock, freeTcpPort, freeUdpPort, reclaimDirLocks, setDirLockScope, type LockedProcess } from "./resources.ts";

/** 止まるまで動き続ける子プロセス（サーバーの代わり）。 */
function sleeper(): LockedProcess & { pid: number; killed: () => boolean } {
  const proc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  const exited = new Promise<number | null>((resolve) => proc.on("exit", (code) => resolve(code)));
  return { pid: proc.pid!, exited, kill: () => proc.kill("SIGKILL"), killed: () => proc.exitCode !== null || proc.signalCode !== null };
}

const lockDir = () => mkdtempSync(join(tmpdir(), "je2be-lock-"));

afterEach(async () => {
  setDirLockScope(undefined);
  await reclaimDirLocks();
});

describe("resources", () => {
  it("finds free ports", async () => {
    const [a, b] = [await freeTcpPort(), await freeUdpPort()];
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(0);
  });

  it("refuses a lock held by a live process and releases it", () => {
    const dir = lockDir();
    const a = new DirLock(dir);
    a.acquire();
    expect(() => new DirLock(dir).acquire()).toThrow(/使用中/);
    a.release();
    const b = new DirLock(dir);
    b.acquire();
    b.release();
  });

  it("takes over a stale lock", () => {
    const dir = lockDir();
    // 存在しないはずのpid
    writeFileSync(join(dir, ".je2be.lock"), "2147483646");
    const lock = new DirLock(dir);
    lock.acquire();
    lock.release();
  });

  it("reclaims an abandoned in-process lock by killing its server so it can be acquired again (#716)", async () => {
    const dir = lockDir();
    const abandoned = new DirLock(dir);
    abandoned.acquire();
    const server = sleeper();
    abandoned.track(server);
    // テストの打ち切り直後と同じ状態：同じプロセスからは取得できない
    expect(() => new DirLock(dir).acquire()).toThrow(/使用中/);

    expect(await reclaimDirLocks()).toEqual([abandoned.path]);
    expect(server.killed()).toBe(true);
    expect(existsSync(abandoned.path)).toBe(false);
    expect(abandoned.isHeld).toBe(false);

    const retry = new DirLock(dir);
    retry.acquire();
    // 打ち切られた側の後片付け（release）が、再取得したロックを消さない
    abandoned.release();
    expect(readFileSync(retry.path, "utf8")).toBe(String(process.pid));
    // 打ち切られた側が再起動しようとしても、起動を拒み、起こしたプロセスを止める
    expect(() => abandoned.assertHeld()).toThrow(/回収済み/);
    const restarted = sleeper();
    expect(() => abandoned.track(restarted)).toThrow(/回収済み/);
    await restarted.exited;
    expect(restarted.killed()).toBe(true);
    retry.release();
  });

  it("reclaims only the locks acquired in the given scope", async () => {
    const shared = new DirLock(lockDir());
    setDirLockScope("file");
    shared.acquire();
    const failedTest = new DirLock(lockDir());
    setDirLockScope("test");
    failedTest.acquire();
    setDirLockScope(undefined);

    expect(await reclaimDirLocks("test")).toEqual([failedTest.path]);
    expect(failedTest.isHeld).toBe(false);
    expect(shared.isHeld).toBe(true);
    expect(existsSync(shared.path)).toBe(true);
    shared.release();
  });

  it("keeps protecting a lock held by another live process", async () => {
    const dir = lockDir();
    const other = sleeper();
    try {
      writeFileSync(join(dir, ".je2be.lock"), String(other.pid));
      expect(() => new DirLock(dir).acquire()).toThrow(new RegExp(`pid ${other.pid}`));
      // 回収はこのプロセスが取得したロックだけを対象にする
      expect(await reclaimDirLocks()).toEqual([]);
      expect(readFileSync(join(dir, ".je2be.lock"), "utf8")).toBe(String(other.pid));
      expect(other.killed()).toBe(false);
      expect(() => new DirLock(dir).acquire()).toThrow(/使用中/);
    } finally {
      other.kill();
      await other.exited;
    }
  });

  it("keeps the lock file when the server does not exit in time", async () => {
    const dir = lockDir();
    const lock = new DirLock(dir);
    lock.acquire();
    lock.track({ kill: () => undefined, exited: new Promise(() => undefined) });
    await expect(lock.reclaim(50)).rejects.toThrow(/終了しませんでした/);
    expect(existsSync(lock.path)).toBe(true);
    expect(() => new DirLock(dir).acquire()).toThrow(/使用中/);
  });
});
