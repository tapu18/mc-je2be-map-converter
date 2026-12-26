import { entityTarget, hasTag, selectRuntimeEntities, type CommandIR, type CommandResult, type ExecutionContext, type RuntimeState } from "@je2be/core/host";
import { NATIVE_FAILED } from "./diagnostics.ts";
import type { EntityRoster } from "./entity-roster.ts";
import { attempt } from "./host-result.ts";
import { currentEntity } from "./replaced-entities.ts";

// 対象をランタイムで選ぶ `tag … add|remove` と、対象が 0 体の `kill`（#1506）。どちらも BE のコマンドを呼ばない。

type Command = NonNullable<CommandIR["command"]>;
type Target = NonNullable<ReturnType<typeof entityTarget>>;
type Plan = {target: Target; tag?: {name: string; add: boolean}};

const plans = new WeakMap<Command, Plan | null>();
function readPlan(command: Command): Plan | null {
  let plan = plans.get(command);
  if (plan === undefined) plans.set(command, plan = compile(command));
  return plan;
}
function compile({name, nodes}: Command): Plan | null {
  if (name !== "tag" && name !== "kill") return null;
  const [targets, operation, tag] = nodes;
  // A name can also be a UUID, which only BE's own failure covers.
  const target = targets?.value?.kind === "selector" ? entityTarget(targets.value) : undefined;
  if (!target) return null;
  if (name === "kill") return {target};
  if (operation?.name !== "add" && operation?.name !== "remove" || tag?.value?.kind !== "word" && tag?.value?.kind !== "string") return null;
  const changed = tag.value.value, add = operation.name === "add";
  return {target: changedBy(target, changed, add), tag: {name: changed, add}};
}

/** Commands that Bedrock runs, for an observer only: every entity that one may change besides the executor. */
const reaches = new WeakMap<Command, Target | null>();
function reachOf(command: Command): Target | null {
  let reach = reaches.get(command);
  if (reach === undefined) reaches.set(command, reach = findReach(command));
  return reach;
}
function findReach({name, nodes}: Command): Target | null {
  if (!/^(?:kill|tp|teleport|effect)$/.test(name)) return null;
  const value = nodes.find(node => node.name === "targets")?.value, target = value?.kind === "selector" ? entityTarget(value) : undefined;
  if (target?.kind !== "selector" || !["a", "e", "s"].includes(target.selector.variable)) return null;
  // Which ones a limit leaves is Bedrock's choice.
  return {...target, selector: {...target.selector, arguments: target.selector.arguments.filter(({key}) => key !== "limit" && key !== "sort")}};
}

/**
 * Leave out the entities that already are as the command makes them, so that the index drops them before any is wrapped.
 * A selector with a limit counts them, and `@s` needs no enumeration.
 */
function changedBy(target: Plan["target"], tag: string, add: boolean): Plan["target"] {
  if (target.kind !== "selector" || !["a", "e"].includes(target.selector.variable)) return target;
  const {selector} = target, {arguments: args} = selector;
  if (args.some(({key, value, negated}) => key === "limit" || key === "tag" && value.kind === "string" && value.value === tag && negated === add)) return target;
  return {...target, selector: {...selector, arguments: [...args, {key: "tag", negated: add, value: {kind: "string", value: tag}}]}};
}

/** Hears what `runSelected` did (#1593). */
export interface SelectionObserver {
  /** The command changed nothing, and what it looked at went through the host. */
  unchanged(): void;
  /** Only this tag of these entities changed. */
  retagged(tag: string, add: boolean, ids: readonly string[]): void;
  /** Bedrock is about to run a command that changes no other entities than these, and what rides them. */
  reaches(ids: readonly string[]): void;
}

/**
 * Run a command without Bedrock's own selection, or return undefined for one that Bedrock must run: any other command, a
 * selector that the runtime cannot evaluate, and a `kill` with a target. Only for a phase that can write to the world.
 */
export function runSelected(state: RuntimeState, roster: EntityRoster, command: Command, context: ExecutionContext, observer?: SelectionObserver): CommandResult | undefined {
  const reach = observer && reachOf(command);
  if (reach) {
    const reached = selectRuntimeEntities(state, context, reach);
    if (Array.isArray(reached)) observer.reaches(reached.map(entity => entity.id));
  }
  const plan = readPlan(command);
  if (!plan) return;
  const entities = selectRuntimeEntities(state, context, plan.target);
  if (!Array.isArray(entities)) return;
  const none = {success: false, error: NATIVE_FAILED} as const;
  if (!plan.tag) {
    if (entities.length) return;
    observer?.unchanged();
    return none;
  }
  const {name, add} = plan.tag;
  // Java counts, and Bedrock is told of, only the entities that change.
  const changing = entities.filter(entity => hasTag(entity, name) !== add);
  if (!changing.length) { observer?.unchanged(); return none; }
  let changed = 0;
  const result = attempt(() => roster.retag(name, () => {
    for (const {id} of changing) {
      const entity = currentEntity(id);
      if (entity && (add ? entity.addTag(name) : entity.removeTag(name))) changed++;
    }
  }));
  observer?.retagged(name, add, changing.map(entity => entity.id));
  if (!result.ok) return {success: false, error: result.error.message};
  return changed ? {success: true, result: changed} : none;
}
