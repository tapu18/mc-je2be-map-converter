import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, scoreHolder, selectEntities, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { assessScore } from "./capability.ts";
import { executeScoreCommand } from "./runtime.ts";

export const scoreRuntime = {
  assess: assessScore,
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    let command = ir.command!;
    if (command.name === "trigger") {
      const player = state.host?.entities().find(e => e.id === context.executor && e.type === "minecraft:player");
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
      enabled.delete(holder);
      return {success: true, result};
    }
    const source = command.nodes.find(node => node.name === "source");
    if (source?.value?.kind === "selector") {
      const target = entityTarget(source.value);
      if (!state.host || !target) return {success: false, error: "unsupported entity selection"};
      const entities = selectEntities(state.host, context, target, state.scores, state.advancements, false, state.predicates);
      if (!Array.isArray(entities)) return entities;
      const [entity] = entities;
      if (!entity) return {success: false, error: "no execution targets"};
      command = {...command, nodes: command.nodes.map(node =>
        node === source ? {...node, value: {kind: "name", value: scoreHolder(entity)}} : node)};
    }
    const node = command.nodes.find(node => node.name === "target" || node.name === "targets");
    if (node?.value?.kind !== "selector") return executeScoreCommand(state.scores, command);
    if (!state.host) return {success: false, error: "unsupported command"};
    const target = entityTarget(node.value);
    if (!target) return {success: false, error: "unsupported entity selection"};
    const entities = selectEntities(state.host, context, target, state.scores, state.advancements, false, state.predicates);
    if (!Array.isArray(entities)) return entities;
    if (!entities.length) return {success: false, error: "no execution targets"};
    if (command.nodes[1]?.name === "get" && entities.length !== 1) return {success: false, error: "expected one score holder"};
    let total = 0;
    for (const entity of entities) {
      const holder = scoreHolder(entity);
      const nodes = command.nodes.map(arg => arg === node ? {...arg, value: {kind: "name" as const, value: holder}} : arg);
      const result = executeScoreCommand(state.scores, {...command, nodes});
      if (!result.success) {
        if (command.nodes[1]?.name === "enable") continue;
        return result;
      }
      total = (total + result.result) | 0;
    }
    if (!total && command.nodes[1]?.name === "enable") return {success: false, error: "no triggers enabled"};
    return {success: true, result: total};
  },
};
