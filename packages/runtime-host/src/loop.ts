import { describeBudget, scheduledFunctionCalls, type CommandIR } from "@je2be/core/host";
import type { RuntimeSession } from "./host.ts";
import { runAdvancementTick } from "./advancement-triggers.ts";
import { tickDeadline } from "./tick-budget.ts";

export interface Scheduler {
  runInterval(callback: () => void, ticks: number): number;
  clearRun(id: number): void;
}

/**
 * Run a command through the session and throw when the runtime must stop: an inconsistent projection, an unknown
 * native result here, an unsupported construct, or an exceeded budget. A line without a BE command is an ordinary
 * failure when the session fails undelegated lines (#353), and so is a function line with an unsupported construct when
 * the session continues on unsupported lines (#679); neither reaches here.
 */
export function executeOrThrow(runtime: RuntimeSession, ir: CommandIR): void {
  const result = runtime.execute(ir);
  if (result.status !== "executed" || !result.projection.ok || "status" in result.core) {
    throw Error(`${ir.source}: ${JSON.stringify(result)}`);
  }
  if (!result.core.success && "budget" in result.core) {
    // Name the function line, the counts and the line that stopped it (#681).
    throw Error(`${ir.source}: ${result.core.error} at ${describeBudget(result.core.budget)}`);
  }
  if (!result.core.success && result.core.error.startsWith("unsupported")) throw Error(`${ir.source}: ${result.core.error}`);
}

/** Run `function #<id>` when the tag exists. */
export function runFunctionTag(runtime: RuntimeSession, id: string): void {
  if (!runtime.state.functionTags.has(id)) return;
  const source = `function #${id}`;
  executeOrThrow(runtime, {source, context: [], command: {name: "function", nodes: [
    {kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id, tag: true}},
  ]}});
}

/** Run one game tick of the runtime: pending scores, queued chains, tick tag, then schedule. */
export function runTick(runtime: RuntimeSession, timeExpired?: () => boolean, tickTag?: () => void): void {
  // Project pending launcher scores, then run chains moved after this tick's command blocks
  // (#93 decision 2), before the tick tag and schedule.
  runtime.beginTick(timeExpired);
  try {
    runtime.recordScoreTick();
    runtime.syncScores();
    runtime.checkTickTime("score synchronization");
    runtime.runQueuedChains();
    runtime.checkTickTime("queued command-block chains");
    if (runtime.state.functionTags.get("minecraft:tick")?.length) tickTag?.();
    runFunctionTag(runtime, "minecraft:tick");
    runtime.checkTickTime("minecraft:tick");
    if (runtime.state.functions.size) for (const {ir} of scheduledFunctionCalls(runtime.state)) executeOrThrow(runtime, ir);
    runtime.checkTickTime("scheduled functions");
    runAdvancementTick(runtime);
    runtime.checkTickTime("advancement processing");
  } finally { runtime.endTick(); }
}

/** Run every tick until a tick throws, then halt the session and stop the interval.
 * The warning gives the milliseconds the stopping tick had run, so a budget stop shows how long its work took (#681).
 */
export function startTicking(runtime: RuntimeSession, commit: () => void, scheduler: Scheduler, warn: (message: string) => void, now: () => number = Date.now, tickTag?: () => void): number {
  const interval = scheduler.runInterval(() => {
    const start = now();
    const timeExpired = tickDeadline(start, now);
    try {
      runTick(runtime, timeExpired, tickTag);
      commit();
      if (timeExpired()) throw Error("time budget exceeded at state commit");
    } catch (error) {
      const elapsed = now() - start;
      runtime.halt();
      scheduler.clearRun(interval);
      warn(`[je2be] tick stopped: ${error} (tick ran ${elapsed} ms)`);
    }
  }, 1);
  return interval;
}
