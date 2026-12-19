// Chunker の CLI を子プロセスとして動かす（#945）。
import { spawnSync } from "node:child_process";
import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 利用者がヒープ上限を指定していないときに付ける JVM の引数 */
export const DEFAULT_CHUNKER_HEAP = "-Xmx2G";
const TIMEOUT_MS = 600_000;
const TAIL_BYTES = 8 * 1024;
const TAIL_LINES = 20;

/**
 * Chunker に付けるヒープ上限の引数。コマンドラインの -Xmx は JAVA_TOOL_OPTIONS より優先されるため、
 * JVM が読む環境変数に上限の指定があれば何も付けず、利用者の値を生かす。
 */
export function chunkerHeapArgs(env: NodeJS.ProcessEnv = process.env): string[] {
  const specified = ["JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS"]
    .some(name => /-Xmx|-XX:(?:MaxHeapSize|MaxRAMPercentage|MaxRAMFraction)=/.test(env[name] ?? ""));
  return specified ? [] : [DEFAULT_CHUNKER_HEAP];
}

/** ログ全体を読まずに、末尾の数行だけを取り出す。 */
function outputTail(fd: number): string {
  const { size } = fstatSync(fd);
  const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
  const read = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
  return buffer.toString("utf8", 0, read).trimEnd().split(/\r?\n/).slice(-TAIL_LINES).join("\n");
}

/** Chunker を実行する。失敗したら、終了状態と出力の末尾を含むエラーを投げる。 */
export function runChunker(java: string, args: readonly string[], timeout = TIMEOUT_MS): void {
  // 出力はメモリにためず一時ファイルへ流す。パイプで受けると maxBuffer（既定 1 MiB）を超えた時点で ENOBUFS になる。
  const dir = mkdtempSync(join(tmpdir(), "je2be-chunker-log-"));
  try {
    // 標準出力と標準エラーが互いを上書きしないよう、同じ fd に追記する。
    const log = openSync(join(dir, "chunker.log"), "a+");
    try {
      const { status, signal, error } = spawnSync(java, [...chunkerHeapArgs(), ...args], { stdio: ["ignore", log, log], timeout });
      if (!error && status === 0) return;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      const state = code === "ETIMEDOUT" ? `${timeout / 1000} 秒でタイムアウト${signal ? `、シグナル ${signal}` : ""}`
        : error ? `起動できない: ${error.message}`
        : signal ? `シグナル ${signal}` : `終了コード ${status}`;
      const tail = outputTail(log);
      const hint = tail.includes("OutOfMemoryError") ? "\nメモリ不足です。環境変数 JAVA_TOOL_OPTIONS=-Xmx4G のようにヒープ上限を増やしてください。" : "";
      throw new Error(`Chunker による地形の変換に失敗しました（${state}）${hint}\n${tail ? `Chunker の出力の末尾:\n${tail}` : "Chunker の出力はありません"}`, error && { cause: error });
    } finally { closeSync(log); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
