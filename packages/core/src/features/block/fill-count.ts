import type { CommandIR } from "../../command/parser.ts";

/**
 * Java's result of `fill` is the number of changed blocks; BE reports 1 for any success. The runtime counts the blocks
 * itself (#1085, #1016), except for `hollow` and `outline`, which still report BE's number.
 */
export function countsFilledBlocks(command: NonNullable<CommandIR["command"]>): boolean {
  if (command.name !== "fill") return false;
  const modes = command.nodes.filter(node => node.kind === "literal").map(node => node.name);
  return modes.length === 0 || modes.length === 1 && ["replace", "keep", "destroy"].includes(modes[0]!);
}

/** Whether something can read the result of the line's terminal. Counting costs a block query. */
export const readsResult = (source: string): boolean => /\bstore result\b|\breturn run\b/.test(source);
