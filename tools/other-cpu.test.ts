import { expect, it } from "vitest";
import { busyMs, otherCores, otherCpu, processMs, remeasure, sampleCpu, type OtherCpu } from "./other-cpu.ts";

const used = (cores: number): OtherCpu => ({ wallMs: 10_000, cpuMs: cores * 10_000 });
/** 用意した CPU 時間を順に返す計測。値は何回目の計測か。 */
const measuring = (others: (OtherCpu | undefined)[]) => {
  let count = 0;
  return async () => ({ value: ++count, other: others[count - 1] });
};

it("counts the time of processes, not interrupts, iowait or steal", () => {
  expect(busyMs("cpu  100 20 30 9999 500 7 8 9 40 0\ncpu0 1 2 3 4 5 6 7 8 9 10\n")).toBe(1500);
  expect(() => busyMs("intr 1 2 3")).toThrow();
});

it("reads utime and stime after a process name with spaces and parentheses", () => {
  expect(processMs("42 (a) b (c)) S 1 42 42 0 -1 4194304 100 0 0 0 250 50 7 7 20 0 1 0 100 1000 10\n")).toBe(3000);
});

it("subtracts the measurement itself from the busy time", () => {
  const other = otherCpu({ at: 1000, busyMs: 50_000, ownMs: 9_000 }, { at: 11_000, busyMs: 85_000, ownMs: 19_000 })!;
  expect(other).toEqual({ wallMs: 10_000, cpuMs: 25_000 });
  expect(otherCores(other)).toBe(2.5);
  // /proc の刻みのずれ
  expect(otherCpu({ at: 0, busyMs: 0, ownMs: 0 }, { at: 100, busyMs: 90, ownMs: 100 })).toEqual({ wallMs: 100, cpuMs: 0 });
  expect(otherCpu(undefined, { at: 100, busyMs: 90, ownMs: 100 })).toBeUndefined();
});

it("gives no sample for a process that is gone", () => {
  expect(sampleCpu([2 ** 30])).toBeUndefined();
});

it("keeps the first run that does not overlap", async () => {
  expect(await remeasure(measuring([used(0.2)]), 2, 1)).toEqual({ value: 1, overlapped: false, attempts: [used(0.2)] });
  expect(await remeasure(measuring([used(1)]), 2, 1)).toMatchObject({ value: 1, overlapped: false });
  expect(await remeasure(measuring([used(4), used(0.3), used(0.1)]), 2, 1)).toEqual({ value: 2, overlapped: false, attempts: [used(4), used(0.3)] });
});

it("marks the least overlapped run when every run up to the limit overlaps", async () => {
  expect(await remeasure(measuring([used(4), used(2), used(3), used(0)]), 2, 1)).toEqual({ value: 2, overlapped: true, attempts: [used(4), used(2), used(3)] });
  expect(await remeasure(measuring([used(4), used(0)]), 0, 1)).toEqual({ value: 1, overlapped: true, attempts: [used(4)] });
});

it("does not judge a run without a CPU time", async () => {
  expect(await remeasure(measuring([undefined, used(0)]), 2, 1)).toEqual({ value: 1, overlapped: false, attempts: [undefined] });
});
