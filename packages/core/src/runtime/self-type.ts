import type { ExecuteStep, ParsedNode } from "../command/parser.ts";
import { targetEntityType } from "../features/entity_nbt/virtual.ts";

/**
 * The executor's Java type after a step, as far as the line says (#1180): `as` and `if entity @s` with a type, `summon`.
 * `open` marks nodes a macro value can change.
 */
export function selfTypeAfter(step: ExecuteStep, self: string | undefined, open: (node: ParsedNode) => boolean = () => false): string | undefined {
  const [first, second] = step.nodes;
  if (step.kind === "as") return first && !open(first) ? targetEntityType(first.value, self) : undefined;
  if (step.kind === "summon") return first?.value?.kind === "resource" && !open(first) ? first.value.id : undefined;
  if (step.kind === "on") return undefined;
  const narrows = step.kind === "if" && first?.name === "entity" && second?.value?.kind === "selector" && second.value.selector.variable === "s" && !open(second);
  return narrows ? targetEntityType(second.value, self) : self;
}
