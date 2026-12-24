// Conversion only: attach the Bedrock block check to `execute if|unless block` (#676).
import type { CommandIR } from "../../command/parser.ts";
import { testsLostFacing } from "./remembered.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";

/**
 * Give `if|unless block` conditions whose Java states map to exactly the Bedrock states they test a
 * `bedrockPredicate`, so the runtime checks them with `Block.matches` instead of reading the block
 * back into Java candidates. Tags, NBT and ambiguous states keep the read path.
 */
export function prepareBlockPredicates(ir: CommandIR, mappings: Pick<MappingLookup, "runtimeBlockPredicate">): void {
  for (const step of ir.context) {
    if ((step.kind !== "if" && step.kind !== "unless") || step.nodes[0]?.name !== "block") continue;
    const predicate = step.nodes[2]?.value;
    if (predicate?.kind !== "block" || predicate.nbt || predicate.tag || predicate.bedrockPredicate) continue;
    const target = mappings.runtimeBlockPredicate(predicate.id, predicate.states);
    if (target) predicate.bedrockPredicate = target;
  }
  if (ir.command?.run) prepareBlockPredicates(ir.command.run, mappings);
}

/** Conditions of a line on states that Bedrock loses and the runtime does not remember (#1341). They fail on such a block. */
export function lostStateWarnings(ir: CommandIR, mappings: Pick<MappingLookup, "lostConditionStates">): string[] {
  const found = new Set<string>();
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) for (const step of line.context) {
    const node = step.nodes[2], block = node?.value;
    if (step.kind !== "if" && step.kind !== "unless" || step.nodes[0]?.name !== "block" || block?.kind !== "block") continue;
    if (block.tag || testsLostFacing(block) || ir.macro?.arguments.some(hole => hole.start < node!.end && hole.end > node!.start)) continue;
    const lost = mappings.lostConditionStates(block.id, block.states);
    if (lost.length) found.add(`ambiguous block state: ${block.id} (${lost.join(", ")})`);
  }
  return [...found];
}
