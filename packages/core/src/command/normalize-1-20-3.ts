import type { CommandIR } from "./parser.ts";

/**
 * 1.20.2 → 1.20.3: a function without `return` stopped reporting how many commands it ran, and the lines of a called
 * function stopped reporting to the caller's stores (#1666). The syntax is the same, so the call carries a mark.
 */
export function normalize1_20_3FunctionResult(ir: CommandIR): CommandIR {
  return ir.command?.name === "function" ? { ...ir, command: { ...ir.command, legacyResult: true } } : ir;
}
