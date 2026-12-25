import { scheduledFunctionCalls, type CommandIR } from "@je2be/core/host";
import type { RuntimeSession } from "./host.ts";
import type { ExecutionLimits } from "./session.ts";
import { runAdvancementTick } from "./advancement-triggers.ts";
import { probeHooks } from "./probe-hooks.ts";
import { loadDeadline, loadExecutionBudget, throwOnBudget, tickDeadline } from "./tick-budget.ts";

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
export function executeOrThrow(runtime: RuntimeSession, ir: CommandIR, limits?: ExecutionLimits): void {
  const result = runtime.execute(ir, undefined, undefined, limits);
  if (result.status !== "executed" || !result.projection.ok || "status" in result.core) {
    throw Error(`${ir.source}: ${JSON.stringify(result)}`);
  }
  throwOnBudget(ir.source, result.core);
  if (!result.core.success && result.core.error.startsWith("unsupported")) throw Error(`${ir.source}: ${result.core.error}`);
}

/** Run `function #<id>` when the tag exists. */
export function runFunctionTag(runtime: RuntimeSession, id: string, limits?: ExecutionLimits): void {
  if (!runtime.state.functionTags.has(id)) return;
  const source = `function #${id}`;
  executeOrThrow(runtime, {source, context: [], command: {name: "function", nodes: [
    {kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id, tag: true}},
  ]}}, limits);
}

/** Run `#minecraft:load` within the startup limits. `start` is when the script turn began, which the watchdog measures. */
export function runLoad(runtime: RuntimeSession, start: number, now: () => number = Date.now): void {
  runFunctionTag(runtime, "minecraft:load", {budget: loadExecutionBudget, timeExpired: loadDeadline(start, now)});
}

/** Run one game tick of the runtime: pending scores, queued chains, mined blocks, tick tag, then schedule. */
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
    runtime.recordQueuedScoreEvents();
    if (runtime.state.functionTags.get("minecraft:tick")?.length) tickTag?.();
    runFunctionTag(runtime, "minecraft:tick");
    runtime.checkTickTime("minecraft:tick");
    // The logical clock also answers `time query gametime`, so it advances in worlds without functions too (#877).
    for (const {ir} of scheduledFunctionCalls(runtime.state)) executeOrThrow(runtime, ir);
    runtime.checkTickTime("scheduled functions");
    runAdvancementTick(runtime);
    runtime.checkTickTime("advancement processing");
  } finally { runtime.endTick(); }
}

/** Run every tick until a tick throws, then halt the session and stop the interval.
 * The warning gives the milliseconds the stopping tick had run, so a budget stop shows how long its work took (#681).
 *
 * `finish` is the rest of the tick's work. Until it ends, an exceeded deadline or a halted session stops the runtime
 * without a commit, and the previous generation stays. A commit that completed is never followed by a stop: the new
 * generation is whole, so a slow one only warns (#873).
 * `prepare` runs before any command of the tick.
 */
export function startTicking(runtime: RuntimeSession, commit: () => void, scheduler: Scheduler, warn: (message: string) => void, now: () => number = Date.now, tickTag?: () => void, finish?: () => void, prepare?: () => void): number {
  const observer = probeHooks.tick;
  const interval = scheduler.runInterval(() => {
    const start = now();
    const timeExpired = tickDeadline(start, now);
    try {
      prepare?.();
      observer?.runStart();
      try { runTick(runtime, timeExpired, tickTag); }
      finally { observer?.runEnd(); }
      finish?.();
      // Work of `finish` reports its own failure and halts the session instead of throwing.
      if (!runtime.isConsistent) throw Error("session halted before state commit");
      if (timeExpired()) throw Error("time budget exceeded before state commit");
      commit();
      observer?.committed();
      if (timeExpired()) warn(`[je2be] slow tick: ${now() - start} ms including the state commit; the runtime continues`);
    } catch (error) {
      const elapsed = now() - start;
      runtime.halt();
      scheduler.clearRun(interval);
      warn(`[je2be] tick stopped: ${error} (tick ran ${elapsed} ms)`);
    }
  }, 1);
  return interval;
}
