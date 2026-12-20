import { readFile } from 'node:fs/promises';
import { agentArguments, AgentLaunchError, isAgent, validateWorkerArgs } from './agent.ts';
import type { Agent } from './agent.ts';
import { managerConfig } from './manager.ts';
import type { ManagerConfig } from './manager.ts';
import { hasLabel } from './policy.ts';
import type { Issue } from './policy.ts';

export interface Config {
  repo: string;
  agent: Agent;
  base: string;
  /** Normalized from a string or a non-empty string array. Recovery issues go to the first one. */
  milestones?: string[];
  pollSeconds: number;
  /** Worker CLIs that may run at once. 1 keeps the poll waiting for its worker. */
  maxParallel: number;
  timeoutSeconds: number;
  maxAttempts: number;
  maxTotalAttempts: number;
  maxRunsPerDay: number;
  limitWaitSeconds: number;
  autoMerge: boolean;
  selfUpdate: boolean;
  agentArgs: string[];
  manager: ManagerConfig;
  workerOverrides: Record<string, { agent?: Agent; agentArgs?: string[] }>;
}

/** Reads the configuration and rejects invalid CLI arguments before anything is launched. */
export async function loadConfig(path: string): Promise<Config> {
  const input: unknown = JSON.parse(await readFile(path, 'utf8'));
  const config = validateConfig(input);
  validateWorkerArgs(config.agentArgs);
  agentArguments(config.agent, config.agentArgs);
  for (const override of Object.values(config.workerOverrides)) {
    const args = override.agentArgs ?? config.agentArgs;
    validateWorkerArgs(args);
    agentArguments(override.agent ?? config.agent, args);
  }
  if (config.manager.enabled) validateWorkerArgs(config.manager.agentArgs);
  managerArguments(config);
  return config;
}

export function managerArguments(config: Config): string[] {
  return config.manager.enabled ? agentArguments(config.manager.agent, config.manager.agentArgs) : [];
}

/** The CLI and arguments for an issue, after applying the override for one of its labels. */
export function workerFor(config: Config, item: Pick<Issue, 'number' | 'labels'>): { agent: Agent; args: string[] } {
  const matching = Object.entries(config.workerOverrides).filter(([label]) => hasLabel(item, label));
  if (matching.length > 1) throw new AgentLaunchError(`Multiple worker overrides match issue #${item.number}: ${matching.map(([label]) => label).join(', ')}`);
  const override = matching[0]?.[1];
  const agent = override?.agent ?? config.agent;
  return { agent, args: agentArguments(agent, override?.agentArgs ?? config.agentArgs) };
}

export function validateConfig(input: unknown): Config {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Config must be an object');
  const raw = input as Record<string, unknown>;
  const defaults = { agent: 'codex', base: 'main', pollSeconds: 60, maxParallel: 1, timeoutSeconds: 3600, maxAttempts: 3, maxTotalAttempts: 10, maxRunsPerDay: 12, limitWaitSeconds: 3600, autoMerge: true, selfUpdate: true, agentArgs: [], workerOverrides: {} };
  const config = { ...defaults, ...raw } as unknown as Config;
  for (const key of Object.keys(raw)) if (![...Object.keys(defaults), 'repo', 'milestone', 'manager'].includes(key)) throw new Error(`Unknown config key: ${key}`);
  config.manager = managerConfig(raw.manager);
  if (!config.workerOverrides || typeof config.workerOverrides !== 'object' || Array.isArray(config.workerOverrides)) throw new Error('Invalid workerOverrides');
  for (const [label, override] of Object.entries(config.workerOverrides)) {
    if (!label || !override || typeof override !== 'object' || Array.isArray(override) || Object.keys(override).some(key => !['agent', 'agentArgs'].includes(key)) ||
      (override.agent !== undefined && !isAgent(override.agent)) ||
      (override.agentArgs !== undefined && (!Array.isArray(override.agentArgs) || !override.agentArgs.every(arg => typeof arg === 'string')))) throw new Error(`Invalid worker override: ${label}`);
  }
  if (typeof config.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(config.repo)) throw new Error('repo must be owner/repository');
  if (!isAgent(config.agent)) throw new Error('agent must be codex, claude, or agy');
  if (typeof config.base !== 'string' || !/^[\w][\w./-]*$/.test(config.base)) throw new Error('Invalid base branch');
  const milestone = raw.milestone;
  if (milestone !== undefined) {
    const list = typeof milestone === 'string' ? [milestone] : milestone;
    if (!Array.isArray(list) || !list.length || !list.every(item => typeof item === 'string' && item) || new Set(list).size !== list.length)
      throw new Error('milestone must be a non-empty string or a non-empty array of distinct non-empty strings');
    config.milestones = list as string[];
  }
  delete (config as { milestone?: unknown }).milestone;
  for (const key of ['pollSeconds', 'maxParallel', 'timeoutSeconds', 'maxAttempts', 'maxTotalAttempts', 'maxRunsPerDay', 'limitWaitSeconds'] as const) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`${key} must be a positive integer`);
  }
  if (typeof config.selfUpdate !== 'boolean') throw new Error('selfUpdate must be a boolean');
  if (typeof config.autoMerge !== 'boolean' || !Array.isArray(config.agentArgs) || !config.agentArgs.every(arg => typeof arg === 'string')) throw new Error('Invalid autoMerge or agentArgs');
  return config;
}
