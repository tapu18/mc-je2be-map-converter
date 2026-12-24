import { copyNbt, type ExecutionContext, type ExecutionResult, type NbtCompound, type RuntimeState, dimensionId, noResult } from "@je2be/core/host";
import { world, type Entity } from "@minecraft/server";
import { BEDROCK_FAILED } from "./diagnostics.ts";
import { identityHolder } from "./holders.ts";
import { bedrockDimension } from "./native.ts";
import { currentEntity } from "./replaced-entities.ts";
import type { Rewrite, RewriteActions, RewriteFunction, RewriteRuntime, RewriteSource, RewriteState } from "./rewrite-api.ts";

// Tier3 の BE 側の実装をランタイムにつなぐ（#1152）。実装は scripts/rewrites.js が登録する。

const registered: { id: string; rewrite: Rewrite }[] = [];
const functions = new Map<string, RewriteFunction>();

/** Called by the pack's entry script before the world loads. `ids` are the functions the conversion adopted. */
export function registerRewrite(id: string, ids: readonly string[], rewrite: Rewrite): void {
  registered.push({id, rewrite});
  for (const name of ids) {
    const run = rewrite.functions?.[name];
    if (run) functions.set(name, run);
  }
}

/** What rewrites need from the session, which knows whether scores can be projected now. */
export interface RewriteHost {
  readonly state: RuntimeState;
  /** Change scores or storage, now or through the projection of the next tick. */
  change<T>(edit: () => T): T;
  runCommand(command: string, context: ExecutionContext): ExecutionResult;
  runFunction(id: string, context: ExecutionContext): ExecutionResult;
}

const holderOf = (holder: Entity | string): string => typeof holder === "string" ? holder : identityHolder(holder);

function rewriteState({state, change}: RewriteHost): RewriteState {
  const {scores, storage} = state;
  const required = (objective: string) => { if (!scores.objectives.has(objective)) throw Error(`unknown objective: ${objective}`); };
  return {
    scores: {
      get: (holder, objective) => scores.get(holderOf(holder), objective),
      set(holder, objective, value) {
        required(objective);
        if (!change(() => scores.set(holderOf(holder), objective, value))) throw Error(`invalid score: ${value}`);
      },
      add(holder, objective, amount) {
        required(objective);
        if (!Number.isInteger(amount)) throw Error(`invalid score: ${amount}`);
        const name = holderOf(holder), value = ((scores.get(name, objective) ?? 0) + amount) | 0;
        change(() => scores.set(name, objective, value));
        return value;
      },
      reset(holder, objective) { change(() => scores.removeScore(holderOf(holder), objective)); },
    },
    storage: {
      get: id => copyNbt(storage.get(id)) as NbtCompound,
      set(id, value) { change(() => { storage.get(id); storage.values.set(id, copyNbt(value) as NbtCompound); }); },
    },
  };
}

function actions(host: RewriteHost, context: ExecutionContext): RewriteActions {
  return {
    runCommand(command) {
      const result = host.runCommand(command, context);
      if (result.success) return result.result;
      if (/Syntax error|inconsistent session|projection failed|not available/.test(result.error)) throw Error(result.error);
      return 0;
    },
    runFunction(id) {
      const result = host.runFunction(id, context);
      return result.success ? result.result : undefined;
    },
  };
}

function contextOf({entity, dimension, location, rotation}: RewriteSource): ExecutionContext {
  return {...(entity && {executor: entity.id}), position: [location.x, location.y, location.z], rotation: [rotation.y, rotation.x], anchor: "feet", dimension: dimensionId(dimension.id)};
}

/** Run a function's implementation. An exception fails this call only, like a Java command that fails. */
export function runRewrite(host: RewriteHost, id: string, context: ExecutionContext, args: NbtCompound | undefined): ExecutionResult {
  const run = functions.get(id);
  if (!run) return {success: false, error: `${BEDROCK_FAILED}: no implementation is registered`};
  try {
    const [x, y, z] = context.position, [yaw, pitch] = context.rotation;
    const value: unknown = run({
      ...rewriteState(host), ...actions(host, context),
      entity: context.executor === undefined ? undefined : currentEntity(context.executor),
      dimension: world.getDimension(bedrockDimension(context.dimension)), location: {x, y, z}, rotation: {x: pitch, y: yaw}, args,
    });
    if (value === undefined) return noResult();
    if (typeof value === "number" && (value | 0) === value) return {success: true, result: value};
    return {success: false, error: `${BEDROCK_FAILED}: returned ${value instanceof Promise ? "a promise" : String(value)} instead of an integer`};
  } catch (error) { return {success: false, error: `${BEDROCK_FAILED}: ${error}`}; }
}

/** Start every rewrite once the session accepts work. One that fails does not stop the others. */
export function startRewrites(host: RewriteHost, warn: (message: string) => void = message => console.warn(message)): void {
  for (const {id, rewrite} of registered) {
    const runtime: RewriteRuntime = {...rewriteState(host), at: source => actions(host, contextOf(source))};
    try { rewrite.start?.(runtime); }
    catch (error) { warn(`[je2be] BEDROCK_FAILED rewrite ${id}: start: ${error}`); }
  }
}
