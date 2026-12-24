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

export const probeHooks: { smoke?: SmokeObserver; tick?: TickObserver } = {};
