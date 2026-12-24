import type { CommandIR } from "../../command/parser.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import type { CapabilityInput } from "../capability.ts";

/** Only converter-validated commands are carried to the host. No client-supplied command text. */
export interface ClickChoice { label: string; command: string; permission: "operator" | "trigger"; native?: string }
export interface ClickText {
  /** The delegated chat line. Absent for a text with nbt components, whose line is built when it runs (#840). */
  chat?: string;
  /** Lines added to such a chat. */
  hints?: string[];
  choices: ClickChoice[];
}
export function clickText(ir: CommandIR): ClickText | undefined {
  if (ir.command?.name !== "tellraw") return;
  const value = ir.command.nodes.find(n => n.value?.kind === "text")?.value;
  return value?.kind === "text" ? value.clicks : undefined;
}
/** The line's plain text before its first choice, without the opening bracket: what tells this line from the others of a menu (#1392). */
export function clickCaption(ir: CommandIR): string {
  const value = ir.command?.nodes.find(n => n.value?.kind === "text")?.value;
  let caption = "";
  // Follows the inheritance of `prepareClickText`. Returns true at the first choice.
  const walk = (tag: NbtTag, inherited = false): boolean => {
    if (tag.type === "list") {
      const head = tag.value[0]?.type === "compound" ? tag.value[0].value : undefined;
      const event = inherited || !!(head?.has("click_event") || head?.has("clickEvent"));
      return tag.value.some((child, i) => walk(child, i ? event : inherited));
    }
    if (tag.type === "compound" && tag.value.size === 1 && tag.value.has("")) return walk(tag.value.get("")!, inherited);
    const c = tag.type === "compound" ? tag.value : undefined;
    const event = inherited || !!(c?.has("click_event") || c?.has("clickEvent"));
    const text = c ? c.get("text") : tag;
    if (text?.type === "string" && text.value) {
      if (event) return true;
      caption += text.value;
    }
    const extra = c?.get("extra");
    return extra?.type === "list" && extra.value.some(child => walk(child, event));
  };
  if (value?.kind === "text") walk(value.value);
  return caption.replace(/\s+/g, " ").replace(/[\s:：(（[［「【<]+$/, "").trim();
}
export const clickRuntime = {
  assess(input: CapabilityInput) {
    return {status: input.status === "parsed" && clickText(input.ir) ? "runtime" as const : "unsupported" as const,
      reason: "tellraw click form", warnings: [], requiredContext: ["executor"]};
  },
};
