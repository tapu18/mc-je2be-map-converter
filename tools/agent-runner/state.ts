import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Agent } from './agent.ts';
import type { ManagerState } from './manager.ts';

export interface Task {
  issue: number;
  branch: string;
  worktree: string;
  claim: string;
  attempts: number;
  totalAttempts?: number;
  phase: 'claiming' | 'working' | 'review' | 'blocked' | 'done';
  error?: string;
  /** The open PR's head has no pull_request CI run. Deleted once one is registered. */
  missingPrCi?: {
    headSha: string;
    since: number;
    pr?: number;
    /** Attempts to start the CI (#1291). Kept when an update-branch of ours changes the head, so retries stay bounded. */
    restarts?: { how: 'update' | 'reopen'; at: number }[];
    /** Set before closing the PR to reopen it; a PR found closed meanwhile is reopened instead of ending the task. */
    reopening?: true;
  };
  /** Reruns requested for PR CI runs whose failed jobs never got a runner (#1245): run ID → attempt that failed and when. */
  runnerReruns?: Record<string, { attempt: number; at: number }>;
  /** Set once the worktree and branches are removed; done tasks stay so the issue is not claimed again. */
  cleaned?: boolean;
  launches?: { agent: string; args: string[]; startedAt: number; finishedAt?: number; pid?: number; counted: boolean; limited?: boolean }[];
}
export interface State {
  version: 1;
  repo: string;
  day: string;
  runs: number;
  tasks: Task[];
  manager?: ManagerState;
  /** Holds per CLI: launches of that CLI wait until `until`. A `failure` hold is a launch that failed before work. */
  limits?: Partial<Record<Agent, { until: number; message: string; kind?: 'quota' | 'failure' }>>;
  codeWarning?: string;
  startupCode?: string[];
  baseRecovery?: Record<number, { rerunRequested?: true; issue?: number }>;
  /** Red full runs (#1343): the rerun request, then the recovery issues that name their failures. */
  fullRecovery?: Record<number, { rerunRequested?: true; rerunAt?: number; issues?: number[] }>;
  /** Closed recovery issues already announced to the open issues about the same tests (#1493). */
  fullClosed?: number[];
  /** PR runs given a turn to run every server test (#1689): run ID → the attempt that may run them. Deleted when it ends. */
  fullTurns?: Record<string, { pr: number; attempt: number; at: number }>;
  /** When this runner last requested a full run because cron was late (#1445). */
  fullStart?: { at: number };
  /**
   * Recovery of failed Converter OS runs on the base by run ID (#1296): the last rerun request, the attempt
   * whose started steps failed first, and the issue that reports the run.
   */
  converterRecovery?: Record<number, { requested?: { attempt: number; at: number }; failedAttempt?: number; issue?: number }>;
  /** Quarantine PRs (#1636): reruns requested by run ID, heads without a pull_request CI by PR, and what PM has to look at. */
  quarantineReruns?: Record<string, { attempt: number; at: number }>;
  quarantineMissingCi?: Record<string, { headSha: string; since: number }>;
  quarantineStuck?: string[];
  /** Last self-update decision: why it was skipped, or the code it switched to. */
  selfUpdate?: { at: number; base?: string; blocked?: string[]; from?: string[]; to?: string[] };
}

const statePathIn = (stateDir: string) => join(stateDir, 'state.json');

export async function readState(stateDir: string): Promise<State> {
  return JSON.parse(await readFile(statePathIn(stateDir), 'utf8')) as State;
}

/** Like readState, but undefined when the runner has not saved a state yet. */
export async function readSavedState(stateDir: string): Promise<State | undefined> {
  try { return await readState(stateDir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

export function assertState(state: State, repo: string): void {
  if (state.version !== 1 || state.repo !== repo || !Array.isArray(state.tasks)) throw new Error('State version/repository mismatch');
}

export interface Store {
  /** The live state. Modules mutate it in place and call save. */
  state: State;
  statePath: string;
  save: () => Promise<void>;
}

export async function openStore(stateDir: string, repo: string): Promise<Store> {
  const statePath = statePathIn(stateDir);
  const state = await readSavedState(stateDir) ?? { version: 1, repo, day: '', runs: 0, tasks: [] };
  assertState(state, repo);
  // Serialized: the CLI spawn callback saves concurrently with the main flow.
  let saving: Promise<void> = Promise.resolve();
  const save = () => saving = saving.catch(() => {}).then(async () => {
    await writeFile(`${statePath}.tmp`, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    await rename(`${statePath}.tmp`, statePath);
  });
  return { state, statePath, save };
}
