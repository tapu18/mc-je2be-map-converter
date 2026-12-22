import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, findEntity, scoreHolder, selectRuntimeEntities, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { assessScore } from "./capability.ts";
import { executeScoreCommand } from "./runtime.ts";

export const scoreRuntime = {
  assess: assessScore,
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const command = ir.command!;
    if (command.name === "trigger") {
      const executor = context.executor === undefined ? undefined : findEntity(state.host, context.executor);
      const player = executor?.type === "minecraft:player" ? executor : undefined;
      const objective = command.nodes[0]?.value;
      if (!player || !objective || !("value" in objective) || typeof objective.value !== "string") return {success: false, error: "trigger requires player and objective"};
      const holder = scoreHolder(player), id = objective.value;
      const enabled = state.scores.triggers.get(id);
      const old = state.scores.get(holder, id);
      if (!enabled?.has(holder) || old === undefined) return {success: false, error: "trigger not enabled"};
      const amount = command.nodes[2]?.value;
      const value = amount?.kind === "number" ? amount.value : 1;
      const result = command.nodes[1]?.name === "set" ? value : (old + value) | 0;
      if (!state.scores.set(holder, id, result)) return {success: false, error: "invalid trigger value"};
      state.scores.setTriggerEnabled(holder, id, false);
      return {success: true, result};
    }
    // Resolve both selections once, then apply every source to each target in order.
    // Sources remain live: swaps and overlapping selections affect subsequent operations.
    const resolve = (node: typeof command.nodes[number] | undefined): string[] | ExecutionResult => {
      if (node?.value?.kind === "name" && node.value.value === "*") {
        // `get` takes one holder, for which Java never expands `*`.
        const holders = command.nodes[1]?.name === "get" ? [] : state.scores.trackedHolders();
        return holders.length ? holders : {success: false, error: "no execution targets"};
      }
      if (node?.value?.kind !== "selector") return [];
      const target = entityTarget(node.value);
      if (!state.host || !target) return {success: false, error: "unsupported entity selection"};
      const entities = selectRuntimeEntities(state, context, target);
      if (!Array.isArray(entities)) return entities;
      if (!entities.length) return {success: false, error: "no execution targets"};
      return entities.map(scoreHolder);
    };
    const node = command.nodes.find(node => node.name === "target" || node.name === "targets");
    if (node?.value?.kind === "selector" && !state.host) return {success: false, error: "unsupported command"};
    const targets = resolve(node);
    if (!Array.isArray(targets)) return targets;
    if (command.nodes[1]?.name === "get" && targets.length > 1) return {success: false, error: "expected one score holder"};
    const source = command.nodes.find(node => node.name === "source");
    const sources = resolve(source);
    if (!Array.isArray(sources)) return sources;
    if (!targets.length && !sources.length) return executeScoreCommand(state.scores, command);
    let total = 0;
    for (const holder of targets.length ? targets : [undefined]) {
      let final = 0;
      for (const sourceHolder of sources.length ? sources : [undefined]) {
        const nodes = command.nodes.map(arg => {
          const value = arg === node ? holder : arg === source ? sourceHolder : undefined;
          return value === undefined ? arg : {...arg, value: {kind: "name" as const, value}};
        });
        const result = executeScoreCommand(state.scores, {...command, nodes});
        if (!result.success) {
          if (command.nodes[1]?.name === "enable") continue;
          return result;
        }
        final = result.result;
      }
      total = (total + final) | 0;
    }
    if (!total && command.nodes[1]?.name === "enable") return {success: false, error: "no triggers enabled"};
    return {success: true, result: total};
  },
};
