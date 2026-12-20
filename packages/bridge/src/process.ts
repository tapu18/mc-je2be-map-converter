import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createWriteStream, openSync, type WriteStream } from "node:fs";
import { createInterface } from "node:readline";

/** 標準出力を1行ずつ扱えるサーバープロセス。ログはファイルにも残す。 */
export class ServerProcess {
  readonly lines: string[] = [];
  private listeners = new Set<(line: string) => void>();
  private proc: ChildProcessWithoutNullStreams;
  private log: WriteStream | undefined;
  readonly exited: Promise<number | null>;

  constructor(cmd: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; logFile?: string; keepLine?: (line: string) => boolean }) {
    // 同期で開く。createWriteStream に開かせると、開く前に呼び出し元がディレクトリを消したとき未処理の ENOENT になる（#1093）
    if (opts.logFile) this.log = createWriteStream(opts.logFile, { fd: openSync(opts.logFile, "w") });
    this.proc = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: "pipe" });
    for (const stream of [this.proc.stdout, this.proc.stderr]) {
      createInterface({ input: stream }).on("line", (line) => {
        this.log?.write(line + "\n");
        if (opts.keepLine?.(line) ?? true) this.lines.push(line);
        for (const l of this.listeners) l(line);
      });
    }
    // close comes after the streams have drained, including markers emitted on the final tick.
    this.proc.on("error", () => {});
    this.proc.stdin.on("error", () => {});
    this.exited = new Promise((resolve) => this.proc.on("close", (code) => { this.log?.end(); resolve(code); }));
  }

  onLine(fn: (line: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** ローカルの性能計測用。 */
  get pid(): number {
    if (this.proc.pid === undefined) throw new Error("server process has no PID");
    return this.proc.pid;
  }

  /** 条件に合う行が出るまで待つ。既に出ている行も対象にする。 */
  waitFor(pred: (line: string) => boolean, timeoutMs: number, what: string): Promise<string> {
    const found = this.lines.find(pred);
    if (found !== undefined) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error(`timeout waiting for ${what}`)); }, timeoutMs);
      const off = this.onLine((line) => {
        if (pred(line)) { clearTimeout(timer); off(); resolve(line); }
      });
      void this.exited.then((code) => { clearTimeout(timer); off(); reject(new Error(`process exited (${code}) while waiting for ${what}`)); });
    });
  }

  write(line: string): void {
    this.proc.stdin.write(line + "\n");
  }

  /** JVM にスレッドダンプを標準出力へ出させる。JVM 以外や起動直後のプロセスは終了し得るため、強制終了の直前だけに使う。 */
  requestThreadDump(): void {
    this.proc.kill("SIGQUIT");
  }

  kill(): void {
    this.proc.kill("SIGKILL");
  }
}
