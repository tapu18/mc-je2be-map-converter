import type { Config } from './config.ts';

/** Values fixed for the lifetime of the runner process, shared by its modules. */
export interface Context {
  config: Config;
  /** Root of the checkout that runs the runner. */
  root: string;
  /** agent-runner/ in the common Git directory: state, lock, logs and worktrees. */
  stateDir: string;
  signal: AbortSignal;
  log: (message: string) => void;
}
