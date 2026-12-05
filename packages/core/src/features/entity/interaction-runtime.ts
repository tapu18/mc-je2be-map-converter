import { interactionLimitations } from "./interaction.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt } from "../../nbt/nbt.ts";
import { resolvePosition, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";

export const interactionRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const entity = input.status === "parsed" ? input.ir.command?.nodes[0]?.value : undefined;
    const supported = input.status === "parsed" && input.ir.command?.name === "summon" && entity?.kind === "resource" && entity.id === "minecraft:interaction";
    const initial = input.status === "parsed" ? input.ir.command?.nodes.find(n => n.value?.kind === "nbt")?.value : undefined;
    const unknown = initial?.kind === "nbt" && initial.value.type === "compound"
      ? [...initial.value.value.keys()].filter(key => !["Tags", "Rotation", "UUID", "width", "height", "response", "interaction", "attack"].includes(key)) : [];
    return {status: supported ? "runtime" : "unsupported", reason: "interaction summon", requiredContext: [], warnings: supported ? [
      `summon NBT 未対応キー: ${interactionLimitations}`,
      ...unknown.map(key => `summon NBT 未対応キー: ${key}`),
    ] : []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const nodes = ir.command!.nodes;
    const position = nodes.find(n => n.value?.kind === "coordinates");
    const initial = nodes.find(n => n.value?.kind === "nbt")?.value;
    return state.host?.summonInteraction?.(context.dimension,
      position ? resolvePosition(position, ir.source, context, state.host) : context.position,
      initial?.kind === "nbt" && initial.value.type === "compound" ? initial.value : nbt.compound({}))
      ?? {success: false, error: "interaction summon host is unavailable"};
  },
};
