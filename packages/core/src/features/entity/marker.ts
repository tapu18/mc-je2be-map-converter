import type { CommandIR } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { resolvePosition, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { nbt } from "../../nbt/nbt.ts";

export function isMarkerSummon(ir: CommandIR): boolean {
  const entity = ir.command?.nodes[0]?.value;
  return ir.command?.name === "summon" && entity?.kind === "resource" && entity.id === "minecraft:marker";
}
export const markerRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    return {status: input.status === "parsed" && isMarkerSummon(input.ir) ? "runtime" : "unsupported", reason: "marker summon", warnings: [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const nodes = ir.command!.nodes;
    const position = nodes.find(node => node.value?.kind === "coordinates");
    const tag = nodes.find(node => node.value?.kind === "nbt")?.value;
    const initial = tag?.kind === "nbt" && tag.value.type === "compound" ? tag.value : nbt.compound({});
    return state.host?.summonMarker?.(context.dimension, position ? resolvePosition(position, ir.source, context, state.host) : context.position, initial)
      ?? {success: false, error: "marker summon host is unavailable"};
  },
};
