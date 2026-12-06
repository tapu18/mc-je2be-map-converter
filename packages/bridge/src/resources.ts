// 複数のエージェントが同じマシンでサーバーを起動しても衝突しないための小道具。
import { createSocket } from "node:dgram";
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

/** 空いているTCPポートを1つ返す。 */
export function freeTcpPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === "object" && addr ? resolve(addr.port) : reject(new Error("no port"))));
    });
  });
}

/** 空いているUDPポートを1つ返す。 */
export function freeUdpPort(type: "udp4" | "udp6" = "udp4"): Promise<number> {
  return new Promise((resolve, reject) => {
    const sock = createSocket(type);
    sock.once("error", reject);
    sock.bind(0, () => {
      const { port } = sock.address();
      sock.close(() => resolve(port));
    });
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** ロックに結び付けて回収する子プロセス。 */
export interface LockedProcess {
  kill(): void;
  readonly exited: Promise<unknown>;
}

/** このプロセスが保持しているロック。テストの打ち切り後に回収するため。 */
const heldLocks = new Set<DirLock>();
let currentScope: unknown;

/**
 * 以降に取得するロックの持ち主（テストなど）を設定する。reclaimDirLocks で持ち主ごとに回収する。
 * undefined で解除する。
 */
export function setDirLockScope(scope: unknown): void {
  currentScope = scope;
}

/**
 * このプロセスで保持したままのロックを回収する。結び付けた子プロセスを強制終了し、終了を待ってからロックを外す。
 * scope を指定すると、その持ち主で取得したロックだけを対象にする。回収したロックファイルのパスを返す。
 * Vitest のタイムアウトはテスト関数を止めないため、打ち切られたテストのサーバーを後続のテストの前に片付ける用途。
 */
export async function reclaimDirLocks(scope?: unknown): Promise<string[]> {
  const targets = [...heldLocks].filter((lock) => scope === undefined || lock.scope === scope);
  const results = await Promise.allSettled(targets.map((lock) => lock.reclaim()));
  const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
  if (errors.length) throw new AggregateError(errors, "failed to reclaim server directory locks");
  return targets.map((lock) => lock.path);
}

/**
 * サーバーディレクトリの排他ロック。同じディレクトリのサーバーを二重に起動しようとしたら例外を投げる。
 * 持ち主のプロセスが終了済みのロックは取り直す。
 * 起動したサーバーは track で結び付ける。回収（reclaim）されたロックは、結び付けたプロセスを終了させ、新しい起動を拒む。
 */
export class DirLock {
  private readonly file: string;
  private held = false;
  private readonly processes = new Set<LockedProcess>();
  /** 取得したときの持ち主（setDirLockScope）。 */
  scope: unknown;

  constructor(dir: string) {
    this.file = join(dir, ".je2be.lock");
  }

  get path(): string {
    return this.file;
  }

  get isHeld(): boolean {
    return this.held;
  }

  acquire(): void {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = openSync(this.file, "wx");
        writeSync(fd, String(process.pid));
        closeSync(fd);
        this.held = true;
        this.scope = currentScope;
        heldLocks.add(this);
        return;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        const owner = Number(readFileSync(this.file, "utf8"));
        if (Number.isInteger(owner) && owner > 0 && alive(owner)) {
          throw new Error(
            `${this.file} は別のプロセス（pid ${owner}）が使用中です。同じ servers/ を共有せず、worktree ごとに npm run setup:servers してください`,
          );
        }
        rmSync(this.file, { force: true });
      }
    }
    throw new Error(`could not acquire ${this.file}`);
  }

  /**
   * 起動したプロセスをロックに結び付ける。ロックが回収済みなら、そのプロセスを止めて例外を投げる
   * （打ち切られたテストが、後続のテストと同じディレクトリでサーバーを起動し直さないように）。
   */
  track(proc: LockedProcess): void {
    if (!this.held) {
      proc.kill();
      this.assertHeld();
    }
    this.processes.add(proc);
    void proc.exited.then(() => this.processes.delete(proc));
  }

  /** 保持していなければ（回収済みなど）例外を投げる。サーバーの設定ファイルを書く前に確かめる。 */
  assertHeld(): void {
    if (!this.held) throw new Error(`${this.file} を保持していません（回収済み）。サーバーを起動しません`);
  }

  release(): void {
    if (!this.held) return;
    rmSync(this.file, { force: true });
    this.held = false;
    heldLocks.delete(this);
  }

  /** 結び付けたプロセスを強制終了し、終了を待ってからロックを外す。 */
  async reclaim(timeoutMs = 30_000): Promise<void> {
    if (!this.held) return;
    // 先に保持を外し、待っている間の track（再起動）を拒む。ファイルは終了を待ってから消す。
    this.held = false;
    const procs = [...this.processes];
    for (const proc of procs) proc.kill();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), timeoutMs); });
    const done = await Promise.race([Promise.all(procs.map((p) => p.exited)).then(() => "exited" as const), timeout]);
    clearTimeout(timer);
    heldLocks.delete(this);
    if (done === "timeout") throw new Error(`${this.file} のサーバーが ${timeoutMs}ms 以内に終了しませんでした`);
    rmSync(this.file, { force: true });
  }
}
