import type { CommandIR } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, selectEntities, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";

/** Selector arguments that BE cannot express, but the runtime evaluates (#690). */
const runtimeArguments = new Set(["nbt", "advancements", "predicate"]);

/** `kill <selector>` whose selector needs the runtime. Other kills keep their native rewrite. */
function runtimeKillTarget(ir: CommandIR) {
  const command = ir.command;
  if (command?.name !== "kill" || command.nodes.length !== 1) return;
  const value = command.nodes[0]!.value;
  if (value?.kind !== "selector" || !value.selector.arguments.some(({key}) => runtimeArguments.has(key))) return;
  return entityTarget(value);
}

/**
 * The runtime selects the entities and kills each with the host's `killEntity`, as a delegated `kill` would.
 * Java fails with no target and otherwise returns the number of entities killed.
 */
export const killRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const runtime = input.status === "parsed" && runtimeKillTarget(input.ir) !== undefined;
    return {status: runtime ? "runtime" : "unsupported", reason: "kill with a runtime selector", warnings: [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const target = runtimeKillTarget(ir);
    if (!target) return {success: false, error: "not a runtime kill"};
    const kill = state.host?.killEntity;
    if (!kill) return {success: false, error: "kill host is unavailable"};
    const entities = selectEntities(state.host, context, target, state.scores, state.advancements, false, state.predicates);
    if (!Array.isArray(entities)) return entities;
    if (!entities.length) return {success: false, error: "no entity was found"};
    for (const entity of entities) {
      const result = kill(entity.id);
      if (!result.success) return result;
    }
    return {success: true, result: entities.length};
  },
};
