import type { RuntimeState } from "@je2be/core/host";
import type { FailureCode } from "./diagnostics.ts";

// 計測・検証用のフック（#968）。変換したワールドでは空のままで、probe/ のエントリだけがワールドの読み込み前に入れる。

/** Observer of `smoke:corpus`. */
export interface SmokeObserver {
  phase(name: "startup" | "load" | "tick" | "init_failed" | "tick_stopped"): void;
  functions(ids: Iterable<string>): void;
  /** `error` may contain names and positions of the map; the observer reports only its fixed reason (#1283). */
  functionFailure(id: string, line: number, code: FailureCode, error: string): void;
  /** A function starts (#1300). */
  functionStarted(id: string): void;
  /** Branches one execution charged (#1300). */
  charged(branches: number): void;
  tickTag(): void;
  repeat(): void;
}

/** Timing points of one tick of `startTicking`. `committed` is not called for a tick that stopped. */
export interface TickObserver {
  runStart(): void;
  runEnd(): void;
  committed(): void;
}

/**
 * Compares every value that a tick reuses with one read again (#1517). Each kind of reuse calls `hit` where it answers
 * from what it keeps; `docs/runtime-architecture.md` has the steps for a new one.
 */
export interface ReuseObserver {
  /** The state whose `executing` names the function line of a hit. */
  started(state: RuntimeState): void;
  /** An operation or command that may write is about to run, to name what a kept value has survived. */
  ran(operation: string): void;
  /** `kept` is about to be used for `what`. `again` reads the same thing without anything kept, and changes nothing. */
  hit(kind: ReuseKind, what: string, kept: unknown, again: () => unknown): void;
}
export type ReuseKind = "entities" | "entity" | "block states" | "block nbt" | "decoded nbt" | "java uuid" | "scores" | "no pots";

export const probeHooks: { smoke?: SmokeObserver; tick?: TickObserver; reuse?: ReuseObserver } = {};
