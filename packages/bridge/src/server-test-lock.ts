// 実サーバーのテスト（vitest.servers.config.ts）の globalSetup。同じマシンの worktree をまたいで1組ずつ実行する。
// サーバー1組で数GBを使い、複数の worker が同時に始めるとメモリが足りなくなるおそれがあるため（#1146）。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

const SQLITE_BUSY = 5;

/** 全 worktree で同じになるよう、一時ディレクトリ（TMPDIR で変わる）ではなくホームに置く。 */
export const serverTestLockPath = process.env.JE2BE_SERVER_TEST_LOCK ?? join(homedir(), ".cache", "je2be", "server-tests.lock");

/** 取れなければ undefined。OS のファイルロックなので、持ち主が強制終了されても残らない。 */
function tryLock(path: string): DatabaseSync | undefined {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    db.exec("BEGIN EXCLUSIVE");
    return db;
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) return undefined;
    throw error;
  }
}

/** 空くまで待ってロックを取り、解放する関数を返す。待機中は持ち主と経過を定期的に表示する。 */
export async function acquireServerTestLock(
  path: string = serverTestLockPath,
  { pollMs = 1000, reportMs = 60_000, log = console.warn }: { pollMs?: number; reportMs?: number; log?: (message: string) => void } = {},
): Promise<() => void> {
  mkdirSync(dirname(path), { recursive: true });
  const ownerPath = `${path}.owner`; // 表示用。排他には使わない
  const started = Date.now();
  let reported = -Infinity;
  for (;;) {
    const db = tryLock(path);
    if (db) {
      writeFileSync(ownerPath, `pid ${process.pid}、${process.cwd()}`);
      return () => { if (db.isOpen) db.close(); };
    }
    if (Date.now() - reported >= reportMs) {
      reported = Date.now();
      let owner = "不明";
      try { owner = readFileSync(ownerPath, "utf8"); } catch { /* 持ち主がまだ書いていない */ }
      log(`別の実サーバーテストの終了を待っています（持ち主: ${owner}、経過 ${Math.round((Date.now() - started) / 1000)}秒）`);
    }
    await delay(pollMs);
  }
}

export default async function setup(): Promise<() => void> {
  return acquireServerTestLock();
}
