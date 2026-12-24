import type { CommandIR } from "../../command/parser.ts";
import type { Frame, RuntimeState } from "../../runtime/command.ts";
import { defaultExecutionContext, dimensionId, entityTarget, scoreHolder, selectRuntimeEntities, type ExecutionContext, type RewardCall, type RuntimeEntity } from "../../runtime/context.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";

import type { AdvancementMode } from "./state.ts";
import { metCriteria, type AdvancementEvent } from "./triggers.ts";

type AdvancementCommand = {
  target: NonNullable<ReturnType<typeof entityTarget>>;
  grant: boolean;
  mode: AdvancementMode;
  id: string;
  criterion?: string | undefined;
};

export function readAdvancementCommand(ir: CommandIR): AdvancementCommand | undefined {
  if (ir.command?.name !== "advancement") return;
  const [operation, targetNode, scope, advancement, criterion] = ir.command.nodes;
  const target = entityTarget(targetNode?.value);
  const grant = operation?.name === "grant";
  if ((!grant && operation?.name !== "revoke") || !target) return;
  const mode = scope?.name;
  if (mode === "everything") return {target, grant, mode, id: ""};
  if (mode !== "only" && mode !== "from" && mode !== "until" && mode !== "through") return;
  if (advancement?.value?.kind !== "resource" || advancement.value.tag) return;
  if (criterion && (mode !== "only" || criterion.value?.kind !== "string")) return;
  return {target, grant, mode, id: advancement.value.id, criterion: criterion?.value?.kind === "string" ? criterion.value.value : undefined};
}

function change(state: RuntimeState, player: RuntimeEntity, id: string, grant: boolean, criterion?: string): {changed: boolean; reward?: RewardCall} {
  const {changed, completed} = state.advancements.change(scoreHolder(player), id, grant, criterion);
  const reward = completed && state.advancements.definitions.get(id)?.reward;
  return {changed, ...(reward && state.functions.has(reward) && {reward: {id: reward, context: {
    ...defaultExecutionContext(), executor: player.id, position: player.position,
    rotation: player.rotation, dimension: dimensionId(player.dimension),
  }}})};
}

/** Grant what an event achieves inside a running command. The caller runs the returned rewards after the command (#1239). */
export function achieveAdvancements(state: RuntimeState, event: AdvancementEvent): RewardCall[] {
  return Array.from(metCriteria(state, event), ([id, criterion]) => change(state, event.player, id, true, criterion).reward).filter(reward => reward !== undefined);
}

function* executeAdvancement(state: RuntimeState, command: AdvancementCommand, context: ExecutionContext): Frame {
  const {target, grant, mode, id, criterion} = command;
  const advancements = state.advancements.select(mode, id);
  if (!advancements.length && mode !== "everything") return {success: false, error: "unknown advancement"};
  if (criterion !== undefined && !state.advancements.definitions.get(id)?.criteria.includes(criterion)) {
    return {success: false, error: "unknown advancement criterion"};
  }

  const players = selectRuntimeEntities(state, context, target, true);
  if (!Array.isArray(players)) return players;
  let result = 0;
  const rewards: RewardCall[] = [];
  for (const player of players) for (const advancement of advancements) {
    yield {kind: "branch"};
    const {changed, reward} = change(state, player, advancement, grant, criterion);
    if (changed) result++;
    if (reward) rewards.push(reward);
  }
  return result ? {success: true, result, ...(rewards.length && {rewards})}
    : {success: false, error: "no advancement changed"};
}

export const advancementRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const supported = readAdvancementCommand(input.ir) !== undefined;
    return {status: supported ? "runtime" : "unsupported", reason: supported ? "advancement runtime" : "unsupported advancement form", warnings: [], requiredContext: []};
  },
  execute: executeAdvancement,
};
