import {
  CommandPermissionLevel, CustomCommandParamType, CustomCommandStatus, system,
  type Entity, type Vector3,
} from "@minecraft/server";
import type { CommandIR } from "../../core/src/command/parser.ts";
import { bedrockTriggerCommand, triggerInputIR, type TriggerOperation } from "../../core/src/features/score/trigger-input.ts";
import { chainLaunchPrefix } from "../../core/src/runtime/command-chain.ts";
import { dimensionId, facingRotation, type Position } from "../../core/src/runtime/context.ts";
import { executeChain, loadChains } from "./command-chains.ts";
import type { RuntimeSession } from "./host.ts";

const positionOf = ({x, y, z}: Vector3): Position => [x, y, z];
const dimensions = new Set(["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"]);
const failure = (message: string) => ({status: CustomCommandStatus.Failure, message});

function functionCall(id: string): CommandIR {
  return {source: `function ${id}`, context: [], command: {name: "function", nodes: [
    {kind: "argument", name: "name", start: 9, end: 9 + id.length, value: {kind: "resource", id, tag: false}},
  ]}};
}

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

export function registerLauncher(getSession: () => RuntimeSession | undefined, getChains: () => ReturnType<typeof loadChains>): void {
  system.beforeEvents.startup.subscribe(({customCommandRegistry}) => {
    customCommandRegistry.registerEnum(triggerOperations, ["add", "set"]);
    customCommandRegistry.registerCommand({
      name: bedrockTriggerCommand,
      description: "Java /trigger: change your own enabled trigger score once",
      permissionLevel: CommandPermissionLevel.Any,
      mandatoryParameters: [{name: "objective", type: CustomCommandParamType.String}],
      optionalParameters: [{name: triggerOperations, type: CustomCommandParamType.Enum}, {name: "value", type: CustomCommandParamType.Integer}],
    }, (origin, objective: string, operation?: string, value?: number) => {
      try { return runTriggerInput(getSession(), origin.sourceEntity, objective, operation, value); }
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
    }, (_origin, name: string, position: Vector3, forward: Vector3, dimension: string, executors?: Entity[]) => {
      const session = getSession();
      if (!session) return failure("runtime session is not ready");
      const isChain = name.startsWith(chainLaunchPrefix);
      const id = isChain || name.includes(":") ? name : `minecraft:${name}`;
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
        const chain = isChain ? getChains().get(id) : undefined;
        if (isChain && (!chain || chain.dimension !== dim)) return failure(`unknown chain in ${dim}: ${id}`);
        if (chain?.deferred) {
          const queued = session.queueChain(() => {
            const result = executeChain(session, chain, context, "writable");
            if ("status" in result) console.warn(`[je2be] ${id}: unknown head outcome`);
          }, chain.order);
          if (queued) return "status" in queued ? failure("runtime has an unknown native outcome") : failure(queued.error);
          // The head's outcome is unknown here. Do not report success to its comparator (#236).
          return failure(`${id} runs after this tick's command blocks`);
        }
        const result = chain ? executeChain(session, chain, context) : session.executeRestricted(functionCall(id), context);
        if ("status" in result) {
          console.warn(`[je2be] je2be:run ${id}: unknown command outcome`);
          return undefined;
        }
        return result.success ? {status: CustomCommandStatus.Success} : failure(result.error);
      } catch (error) {
        return failure(String(error));
      }
    });
  });
}
