// 実機テスト用：生成した je2be_init パックに、ランタイムの状態を読み書きするプローブを足す。
// ゲーム内の側は packages/runtime-host/src/probe/runtime-probe.ts。
import { nbtToPlain, type NbtTag } from "@je2be/core";
import type { BedrockServer } from "./bedrock.ts";
import { installPackProbe } from "./pack-probe.ts";
import type { ProbeConfigs, TickLines, TickSample, TickStages } from "./probe-contract.ts";

const TICK_SAMPLE_LIMIT = 100_000;

export type RuntimeProbeOptions = Omit<ProbeConfigs["runtime-probe"], "sampleLimit">;

/** Load the probe next to the pack's runtime. It also times each tick through the runtime's typed hooks (#733, #770). */
export function addRuntimeProbe(packDir: string, options: RuntimeProbeOptions = {}): void {
  installPackProbe(packDir, "runtime-probe", { sampleLimit: TICK_SAMPLE_LIMIT, ...options });
}

let next = 1;
/** Send a `ProbeRequest`, or the request of a test's own pack that answers in the same form. */
export async function probe<T>(bds: BedrockServer, op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
  const id = next++;
  bds.console(`scriptevent je2be:probe ${JSON.stringify({id, op, ...args})}`);
  const line = await bds.waitForLog(l => l.includes(`JE2BE_PROBE {"id":${id},`), timeoutMs, `probe ${op}`);
  const res = JSON.parse(line.slice(line.indexOf("JE2BE_PROBE ") + 12)) as {ok: boolean; result?: T; error?: string};
  if (!res.ok) throw Error(`probe ${op}: ${res.error}`);
  return res.result as T;
}

export interface TickCostSamples {
  samples: TickSample[];
  propertyBytes: number;
  propertyKeys: number;
  stages?: TickStages;
  lines?: TickLines;
}

/** Take every tick sample recorded since the last call, with the current dynamic property totals. */
export async function probeTickCost(bds: BedrockServer): Promise<TickCostSamples> {
  const samples: TickSample[] = [];
  for (;;) {
    const part = await probe<TickCostSamples & {remaining: number}>(bds, "tickCost", {take: 2000});
    samples.push(...part.samples);
    if (!part.remaining) return {samples, propertyBytes: part.propertyBytes, propertyKeys: part.propertyKeys, ...(part.stages && {stages: part.stages}), ...(part.lines && {lines: part.lines})};
  }
}

const decode = (_key: string, value: unknown) =>
  value && typeof value === "object" && Array.isArray((value as {entries?: unknown}).entries)
    ? new Map((value as {entries: [string, unknown][]}).entries) : value;

/**
 * Read runtime storage of a converted world started with addRuntimeProbe, as plain values like the Java dump.
 * IDs the runtime does not hold are left out, so a required path under them is reported missing.
 */
export async function probeStorage(bds: BedrockServer, ids: string[], timeoutMs = 30_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const id = next++;
    bds.console(`scriptevent je2be:probe ${JSON.stringify({id, op: "storage", ids})}`);
    const line = await bds.waitForLog(l => l.includes(`JE2BE_PROBE {"id":${id},`), Math.max(1, deadline - Date.now()), "probe storage");
    const res = JSON.parse(line.slice(line.indexOf("JE2BE_PROBE ") + 12), decode) as {ok: boolean; result?: Record<string, NbtTag | null>; error?: string};
    if (res.ok) {
      return Object.fromEntries(Object.entries(res.result!).flatMap(([key, tag]) => tag ? [[key, nbtToPlain(tag)]] : []));
    }
    // After a restart the runtime assigns its session once initialization finishes.
    if (res.error !== "Error: runtime not initialized" || Date.now() > deadline) throw Error(`probe storage: ${res.error}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
