// 計測の間に、計測以外のプロセスが使った CPU 時間（#1560）。Linux の /proc を読む。
import { readFileSync } from "node:fs";

/** 観測窓の実時間と、その間に計測以外（この Node プロセスと BDS を除く全プロセス）が使った CPU 時間。 */
export interface OtherCpu { wallMs: number; cpuMs: number }
export interface CpuSample { at: number; busyMs: number; ownMs: number }

// USER_HZ。/proc の CPU 時間の単位で、Linux の x86・arm64 では 100 に固定されている
const MS_PER_CLOCK = 10;

/** user・nice・system の合計。割り込みと iowait はプロセスの仕事ではないので入れない。guest は user に含まれる。 */
export function busyMs(stat: string): number {
  const fields = /^cpu\s+(\d+) (\d+) (\d+) /m.exec(stat);
  if (!fields) throw new Error("/proc/stat に cpu の行がありません");
  return (Number(fields[1]) + Number(fields[2]) + Number(fields[3])) * MS_PER_CLOCK;
}

/** /proc/<pid>/stat の utime と stime の合計。プロセス名は空白や括弧を含みうるので、最後の括弧の後から数える。 */
export function processMs(stat: string): number {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(fields[11]) + Number(fields[12])) * MS_PER_CLOCK;
}

/** /proc がない OS や、終了したプロセスでは undefined。 */
export function sampleCpu(pids: readonly number[]): CpuSample | undefined {
  try {
    return { at: performance.now(), busyMs: busyMs(readFileSync("/proc/stat", "utf8")),
      ownMs: pids.reduce((sum, pid) => sum + processMs(readFileSync(`/proc/${pid}/stat`, "utf8")), 0) };
  } catch {
    return undefined;
  }
}

/** 2 つの記録の間の値。時計の刻みのずれで負になる分は 0 にする。 */
export function otherCpu(start: CpuSample | undefined, end: CpuSample | undefined): OtherCpu | undefined {
  if (!start || !end || end.at <= start.at) return undefined;
  return { wallMs: end.at - start.at, cpuMs: Math.max(0, end.busyMs - start.busyMs - (end.ownMs - start.ownMs)) };
}

/** 平均で何コア分を使っていたか。観測窓の長さが違う回どうしを比べられる。 */
export const otherCores = ({ wallMs, cpuMs }: OtherCpu): number => cpuMs / wallMs;

export interface Attempts<T> { value: T; overlapped: boolean; /** 採らなかった回も含む、測った順の値 */ attempts: (OtherCpu | undefined)[] }

/**
 * 計測以外の CPU 時間がしきい値（コア数）を超えたら、`retries` 回まで測り直す。上限まで超えたら、いちばん少ない回を印付きで返す。
 * CPU 時間を測れなかった回は判定できないので、印を付けず測り直さない。
 */
export async function remeasure<T>(measure: () => Promise<{ value: T; other?: OtherCpu | undefined }>, retries: number, limit: number): Promise<Attempts<T>> {
  const attempts: (OtherCpu | undefined)[] = [];
  let best: { value: T; cores: number } | undefined;
  for (;;) {
    const { value, other } = await measure();
    attempts.push(other);
    if (!other || otherCores(other) <= limit) return { value, overlapped: false, attempts };
    const cores = otherCores(other);
    if (!best || cores < best.cores) best = { value, cores };
    if (attempts.length > retries) return { value: best.value, overlapped: true, attempts };
  }
}
