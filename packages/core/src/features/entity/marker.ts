import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { resolvePosition, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { nbt } from "../../nbt/nbt.ts";
import { initialStateWarning, prepareEntityInitialState } from "./initial-state.ts";

export function isMarkerSummon(ir: CommandIR): boolean {
  const entity = ir.command?.nodes[0]?.value;
  return ir.command?.name === "summon" && entity?.kind === "resource" && entity.id === "minecraft:marker";
}
/** The initial NBT, and its `CustomName` as other summons read it (#990). */
function markerInitial(ir: CommandIR) {
  const tag = ir.command!.nodes.find(node => node.value?.kind === "nbt")?.value;
  const initial = tag?.kind === "nbt" && tag.value.type === "compound" ? tag.value : nbt.compound({});
  const customName = initial.value.get("CustomName");
  const {state, issues} = prepareEntityInitialState("minecraft:marker", nbt.compound(customName ? {CustomName: customName} : {}), irTextFormat(ir));
  return {initial, name: state.name, warnings: issues.map(initialStateWarning)};
}
export const markerRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const supported = input.status === "parsed" && isMarkerSummon(input.ir);
    return {status: supported ? "runtime" : "unsupported", reason: "marker summon", warnings: supported ? markerInitial(input.ir).warnings : [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const nodes = ir.command!.nodes;
    const position = nodes.find(node => node.value?.kind === "coordinates");
    const {initial, name} = markerInitial(ir);
    return state.host?.summonMarker?.(context.dimension, position ? resolvePosition(position, ir.source, context, state.host) : context.position, initial, name)
      ?? {success: false, error: "marker summon host is unavailable"};
  },
};
