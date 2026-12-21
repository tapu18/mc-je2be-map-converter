// ゲーム内のプローブ（packages/runtime-host/src/probe/）と Node 側で共有する型（#968）。
// ゲーム内の型検査にも入るため、型だけを書き、Node の型や他のモジュールを参照しない。

export type RuntimeStep = { run: string } | { ticks: number } | { restart: true };

/** Scores and storage IDs a snapshot reports, on a console line that starts with `mark`. */
export interface SnapshotConfig {
  mark: string;
  scores: string[];
  storage: string[];
}

export interface ActionsConfig extends SnapshotConfig {
  steps: RuntimeStep[];
  restartMark: string;
  /** World dynamic property that keeps the next step across a restart. */
  stepProperty: string;
  /** Wait for the `je2be_scenario:players_ready` script event. */
  waitPlayers: boolean;
  /** Wait for the observed area on the first start too, not only after a restart. */
  waitFirstStart: boolean;
}

/** Each probe module and the constant `PROBE_CONFIG` it is built with. */
export interface ProbeConfigs {
  "runtime-probe": { sampleLimit: number };
  "smoke-corpus": { marker: string; ticks: number };
  "load-tick": SnapshotConfig & { ticks: number };
  "tick-end": SnapshotConfig & { ticks: number };
  "runtime-actions": ActionsConfig;
}

/** Requests of `runtime-probe`, sent as the message of `scriptevent je2be:probe`. */
export type ProbeRequest = { id: number } & (
  | { op: "get"; keys: string[] }
  | { op: "stateIndex" }
  | { op: "storage"; ids: string[] }
  | { op: "interact"; name: string; tag: string }
  | { op: "tickCost"; take: number }
  | { op: "set"; entries: [key: string, value: string | number | boolean | null][] }
  | { op: "put"; key: string; char: string; length: number }
  | { op: "keys"; prefix: string }
  | { op: "bytes" }
  | { op: "fill"; from: number; to: number; char: string; length: number }
  | { op: "check"; from: number; to: number; length: number });

/**
 * [Date.now() at the tick callback, runTick ms, the rest up to the state commit ms] (1 ms resolution), then what the
 * runtime's executions charged since the previous commit, including launches from command blocks (#1135): instructions,
 * branches, and the most branches of one execution, which is what the branch budget limits.
 */
export type TickSample = [start: number, run: number, commit: number, instructions: number, branches: number, maxBranches: number];
/** Inclusive ms and calls of timed session methods inside runTick, by call path (#770). */
export type TickStages = Record<string, [ms: number, calls: number]>;
