import type { CommandIR } from "../../command/parser.ts";
import type { CapabilityInput } from "../capability.ts";

/** Only converter-validated commands are carried to the host. No client-supplied command text. */
export interface ClickChoice { label: string; command: string; permission: "operator" | "trigger"; native?: string }
export interface ClickText { chat: string; choices: ClickChoice[] }
export function clickText(ir: CommandIR): ClickText | undefined {
  if (ir.command?.name !== "tellraw") return;
  const value = ir.command.nodes.find(n => n.value?.kind === "text")?.value;
  return value?.kind === "text" ? value.clicks : undefined;
}
export const clickRuntime = {
  assess(input: CapabilityInput) {
    return {status: input.status === "parsed" && clickText(input.ir) ? "runtime" as const : "unsupported" as const,
      reason: "tellraw click form", warnings: [], requiredContext: ["executor"]};
  },
};
