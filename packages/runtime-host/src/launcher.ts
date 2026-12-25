import {
  CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus, system, world,
  type Entity, type Player, type Vector3,
} from "@minecraft/server";
import { bedrockTriggerCommand, triggerInputIR, chainLaunchPrefix, dimensionId, facingRotation, functionCall, type CommandResult, type ExecutionContext, type TriggerOperation, type Position } from "@je2be/core/host";
import { executeChain, loadChains } from "./command-chains.ts";
import { DETAIL_PROPERTY, type Diagnostics } from "./diagnostics.ts";
import type { RuntimeSession } from "./host.ts";
import { probeHooks } from "./probe-hooks.ts";
import type { StartupQueue } from "./startup-queue.ts";
import { BudgetError, throwOnBudget, launchDeadline } from "./tick-budget.ts";

const positionOf = ({x, y, z}: Vector3): Position => [x, y, z];
const dimensions = new Set(["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"]);
const failure = (message: string) => ({status: CustomCommandStatus.Failure, message});

const diagnosticsModes = "je2be:diagnostics_mode";
const triggerOperations = `${bedrockTriggerCommand}_operation`;

/**
 * Player-typed `/trigger` (#724): `/je2be:trigger <objective> [add|set <value>]` runs Java's `trigger` in the runtime,
 * sharing its enable flags and consumption. Like Java, it needs no operator level and always targets the source player.
 */
export function runTriggerInput(session: RuntimeSession | undefined, source: Entity | undefined, objective: string, operation?: string, value?: number) {
  if (!session) return failure("runtime session is not ready");
  if (source?.typeId !== "minecraft:player") return failure("only a player can trigger an objective");
  if (operation !== undefined && operation !== "add" && operation !== "set") return failure(`unknown operation: ${operation}`);
  if (operation !== undefined && value === undefined) return failure(`${operation} needs a value`);
  if (operation === undefined && value !== undefined) return failure("add or set must precede the value");
  const ir = triggerInputIR(objective, operation as TriggerOperation | undefined, value);
  if ("error" in ir) return failure(ir.error);
  const {x, y, z} = source.location, rotation = source.getRotation();
  const result = session.executeRestricted(ir, {
    executor: source.id, position: [x, y, z], rotation: [rotation.y, rotation.x], anchor: "feet", dimension: dimensionId(source.dimension.id),
  });
  if ("status" in result) return failure("runtime has an unknown native outcome");
  return result.success ? {status: CustomCommandStatus.Success, message: `Triggered [${objective}] (${operation === "set" ? `set value to ${value}` : `added ${value ?? 1} to value`})`} : failure(result.error);
}

/** The next tick would commit what a budget stop in the launch callback left, so stop the runtime as in a tick (#873). */
function haltOnBudget<T>(session: RuntimeSession, id: string, run: () => T): T {
  try { return run(); }
  catch (error) {
    if (error instanceof BudgetError) {
      session.halt();
      console.warn(`[je2be] runtime stopped: ${id}: ${error.message}`);
    }
    throw error;
  }
}

/** Run a chain in the launch callback. Throws a `BudgetError` after stopping the runtime (#873). */
export function runChain(session: RuntimeSession, id: string, chain: Parameters<typeof executeChain>[1], context: ExecutionContext): ReturnType<typeof executeChain> {
  return haltOnBudget(session, id, () => executeChain(session, chain, context));
}

/**
 * Run a function launched directly by `je2be:run <function>` in the launch callback, like a chain of one command block:
 * the same budgets and deadline, and an exceeded one stops the runtime (#1109).
 */
export function runFunction(session: RuntimeSession, id: string, context: ExecutionContext): CommandResult {
  return haltOnBudget(session, id, () => {
    const ir = functionCall(id);
    const result = session.executeRestricted(ir, context, undefined, launchDeadline(Date.now()));
    throwOnBudget(ir.source, result);
    return result;
  });
}

export function registerLauncher(getSession: () => RuntimeSession | undefined, getChains: () => ReturnType<typeof loadChains>, startup: StartupQueue, diagnostics: Diagnostics): void {
  /** The last tick each waiting launch of a repeating command block arrived (#857). */
  const repeated = new Map<string, number>();
  const launch = (session: RuntimeSession, id: string, dim: string, context: ExecutionContext) => {
    const isChain = id.startsWith(chainLaunchPrefix);
    const chain = isChain ? getChains().get(id) : undefined;
    if (isChain && (!chain || chain.dimension !== dim)) throw Error(`unknown chain in ${dim}: ${id}`);
    if (chain?.deferred) {
      const queued = session.queueChain(() => {
        const result = executeChain(session, chain, context, "writable");
        if ("status" in result) diagnostics.once(`${id}: unknown head outcome`, `[je2be] ${id}: unknown head outcome`);
      }, chain.order);
      if (queued) return "status" in queued ? failure("runtime has an unknown native outcome") : failure(queued.error);
      // The head's outcome is unknown here. Do not report success to its comparator (#236).
      return failure(`${id} runs after this tick's command blocks`);
    }
    if (!chain && session.state.bedrockFunctions.has(id)) {
      // A Bedrock implementation may change the world, which a command callback cannot (#1152).
      const queued = session.queueChain(() => { session.executeQueued(functionCall(id), context); });
      return failure(queued ? "runtime cannot run the function now" : `${id} runs after this tick's command blocks`);
    }
    const result = chain ? runChain(session, id, chain, context) : runFunction(session, id, context);
    if ("status" in result) {
      diagnostics.once(`je2be:run ${id}: unknown command outcome`, `[je2be] je2be:run ${id}: unknown command outcome`);
      return undefined;
    }
    if (result.success) return {status: CustomCommandStatus.Success};
    // Lines inside a function report themselves; a function that does not exist has none.
    if (!chain && !session.state.functions.has(id)) diagnostics.report("UNKNOWN_FUNCTION", undefined, `je2be:run ${id}`, result.error);
    return failure(result.error);
  };
  system.beforeEvents.startup.subscribe(({customCommandRegistry}) => {
    customCommandRegistry.registerEnum(triggerOperations, ["add", "set"]);
    customCommandRegistry.registerEnum(diagnosticsModes, ["on", "off"]);
    customCommandRegistry.registerCommand({
      name: "je2be:diagnostics",
      description: "Also write failures that Java has too to the content log, once per function line",
      permissionLevel: CommandPermissionLevel.GameDirectors,
      mandatoryParameters: [{name: diagnosticsModes, type: CustomCommandParamType.Enum}],
    }, (_origin, mode: string) => {
      const on = mode === "on";
      diagnostics.setDetailed(on);
      // A command callback cannot write world state.
      system.run(() => world.setDynamicProperty(DETAIL_PROPERTY, on || undefined));
      return {status: CustomCommandStatus.Success, message: `je2be diagnostics: ${on ? "on" : "off"}`};
    });
    customCommandRegistry.registerCommand({
      name: bedrockTriggerCommand,
      description: "Java /trigger: change your own enabled trigger score once",
      permissionLevel: CommandPermissionLevel.Any,
      mandatoryParameters: [{name: "objective", type: CustomCommandParamType.String}],
      optionalParameters: [{name: triggerOperations, type: CustomCommandParamType.Enum}, {name: "value", type: CustomCommandParamType.Integer}],
    }, (origin, objective: string, operation?: string, value?: number) => {
      const source = origin.sourceEntity;
      try {
        if (!getSession() && source?.typeId === "minecraft:player") {
          const refused = startup.defer(() => {
            if (!source.isValid) return;
            const {message} = runTriggerInput(getSession(), source, objective, operation, value);
            (source as Player).sendMessage(message);
          });
          return refused ? failure(refused) : {status: CustomCommandStatus.Success, message: "The world is still starting; the trigger runs when it is ready"};
        }
        return runTriggerInput(getSession(), source, objective, operation, value);
      }
      catch (error) { return failure(String(error)); }
    });
    customCommandRegistry.registerCommand({
      name: "je2be:run",
      description: "Run a converted Java function or command-block chain",
      permissionLevel: CommandPermissionLevel.GameDirectors,
      mandatoryParameters: [
        {name: "function", type: CustomCommandParamType.String},
        {name: "position", type: CustomCommandParamType.Location},
        {name: "forward", type: CustomCommandParamType.Location},
        {name: "dimension", type: CustomCommandParamType.String},
      ],
      optionalParameters: [{name: "executor", type: CustomCommandParamType.EntitySelector}],
    }, (origin, name: string, position: Vector3, forward: Vector3, dimension: string, executors?: Entity[]) => {
      if (probeHooks.smoke && origin.sourceBlock?.typeId === "minecraft:repeating_command_block") probeHooks.smoke.repeat();
      const id = name.startsWith(chainLaunchPrefix) || name.includes(":") ? name : `minecraft:${name}`;
      try {
        if (executors && executors.length !== 1) return failure("executor must select exactly one entity");
        const executor = executors?.[0];
        const dim = dimensionId(dimension);
        if (!dimensions.has(dim)) return failure(`unknown dimension: ${dimension}`);
        const from = positionOf(position), to = positionOf(forward);
        if (from.every((value, axis) => value === to[axis])) return failure("forward must differ from position");
        const context = {
          ...(executor && {executor: executor.id}), position: from, rotation: facingRotation(from, to),
          anchor: "feet" as const, dimension: dim,
        };
        const session = getSession();
        if (session) return launch(session, id, dim, context);
        const block = origin.sourceBlock;
        const key = block && JSON.stringify([block.dimension.id, block.location, id, context]);
        const repeats = block?.typeId === "minecraft:repeating_command_block";
        if (key !== undefined && repeats) repeated.set(key, system.currentTick);
        const refused = startup.defer(() => {
          // A block still repeating launches again by itself, as in Java's first tick. One that stopped owes its launch.
          if (key !== undefined && repeats && system.currentTick - repeated.get(key)! <= 2) return;
          const started = getSession();
          if (!started) throw Error("runtime session is not ready");
          if (executor && !executor.isValid) throw Error(`je2be:run ${id}: the executor is gone`);
          launch(started, id, dim, context);
        }, key);
        // As for a moved chain, the outcome is unknown here: do not report success (#236).
        return failure(refused ?? `${id} runs when the runtime has started`);
      } catch (error) {
        return failure(String(error));
      }
    });
  });
}
