// `execute summon <entity>` (#963). Java summons the entity at the execution position, as `summon` without NBT does,
// and only the executor changes: the position, rotation, anchor and dimension stay.
import { bedrockEntityType } from "../../command/bedrock-command-ids.ts";
import type { CommandIR, ExecuteStep } from "../../command/parser.ts";
import { nbt } from "../../nbt/nbt.ts";
import type { ExecutionContext, ExecutionHost, SummonResult } from "../../runtime/context.ts";
import { isDisplayType } from "./display-schema.ts";
import { displayWarnings } from "./display.ts";
import { interactionLimitations } from "./interaction.ts";
import { UNSUMMONABLE } from "./rewrite.ts";
import { isSpecialSummon, prepareSpecialSummon } from "./special-summon.ts";
import { boatApproximation, frameReason, summonBoat } from "./summon.ts";

/** A macro value cannot fill this argument: templates reject its parser. */
function summonedType(step: ExecuteStep): string | undefined {
  const [node] = step.nodes;
  return step.kind === "summon" && node?.value?.kind === "resource" && !node.value.tag ? node.value.id : undefined;
}

/** Why Bedrock cannot summon the type a step names. */
export function executeSummonRejection(step: ExecuteStep): string | undefined {
  const type = summonedType(step);
  if (type === undefined) return;
  if (isSpecialSummon(type)) {
    const prepared = prepareSpecialSummon(undefined, type, nbt.compound({}));
    return "error" in prepared ? `unsupported execute step: execute summon ${type} (${prepared.error})` : undefined;
  }
  const reason = !bedrockEntityType(type) && !summonBoat(type) ? `BE に対応のない召喚エンティティ${frameReason(type)}` : UNSUMMONABLE.has(type) ? "BE で召喚できない種類" : undefined;
  return reason && `unsupported execute step: execute summon ${type} (${reason})`;
}

/** What the substitutes that a line's `execute summon` steps create do not reproduce, through `return run`. */
export function executeSummonWarnings(ir: CommandIR): string[] {
  const warnings = new Set<string>();
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) for (const step of line.context) {
    const type = summonedType(step);
    if (type === "minecraft:interaction") warnings.add(`summon NBT 未対応キー: ${interactionLimitations}`);
    else if (type && summonBoat(type)?.oak === false) warnings.add(boatApproximation);
    else if (type && isDisplayType(type)) for (const warning of displayWarnings(type)) warnings.add(warning);
  }
  return [...warnings];
}

/** Summons the step's entity through the host, or undefined when the type or the host does not allow it. */
export function executeSummoner(step: ExecuteStep, host: ExecutionHost | undefined): ((context: ExecutionContext) => SummonResult) | undefined {
  const type = summonedType(step);
  if (type === undefined || !host || executeSummonRejection(step)) return;
  const empty = () => nbt.compound({});
  if (type === "minecraft:marker") return host.summonMarker && (({dimension, position}) => host.summonMarker!(dimension, position, empty()));
  if (type === "minecraft:interaction") return host.summonInteraction && (({dimension, position}) => host.summonInteraction!(dimension, position, empty()));
  if (isDisplayType(type)) return host.summonDisplay && (({dimension, position}) => host.summonDisplay!(dimension, position, type, empty()));
  const bedrock = summonBoat(type)?.type ?? bedrockEntityType(type)!;
  const prepared = isSpecialSummon(type) ? prepareSpecialSummon(undefined, type, empty()) : undefined;
  const special = prepared && "special" in prepared ? prepared.special : undefined;
  return host.summonEntity && (({dimension, position}) => host.summonEntity!(dimension, position, {type: bedrock, tags: [], rotation: [0, 0], state: {}, natural: true, ...(special && {special})}));
}
