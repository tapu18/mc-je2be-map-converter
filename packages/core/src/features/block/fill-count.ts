import type { CommandIR } from "../../command/parser.ts";

/**
 * Java's result of `fill` is the number of changed blocks; BE reports 1 for any success. The runtime counts the blocks
 * itself for `fill … replace <filter>` (#1085). Other forms still report BE's number.
 */
export function countsFilledBlocks(command: NonNullable<CommandIR["command"]>): boolean {
  return command.name === "fill" && command.nodes.some(node => node.name === "filter")
    && command.nodes.filter(node => node.kind === "literal").length === 1;
}

/** Whether something can read the result of the line's terminal. Counting costs a block query. */
export const readsResult = (source: string): boolean => /\bstore result\b|\breturn run\b/.test(source);
