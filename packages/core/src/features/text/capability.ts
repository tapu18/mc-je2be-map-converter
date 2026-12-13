import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { invalidCapability } from "../capability.ts";
import { profileText, type TextProfile } from "./components.ts";
import { nbtTextRuntime } from "./nbt-text.ts";

/** テキストを出すコマンド（tellraw、title の title・subtitle・actionbar） */
export interface TextCommandPlan {
  command: "tellraw" | "title";
  /** title のときの表示場所 */
  display?: "title" | "subtitle" | "actionbar";
  text: ParsedNode;
  profile: TextProfile;
}

export function textCommandPlan(ir: CommandIR): TextCommandPlan | undefined {
  let command = ir.command;
  // return run tellraw … も同じテキストを出す
  while (command?.name === "return" && command.run) command = command.run.command;
  if (command?.name !== "tellraw" && command?.name !== "title") return undefined;
  const text = command.nodes.find(n => n.value?.kind === "text");
  if (text?.value?.kind !== "text") return undefined;
  const display = command.name === "title" ? command.nodes.find(n => n.kind === "literal")?.name : undefined;
  return {
    command: command.name,
    ...(display === "title" || display === "subtitle" || display === "actionbar" ? { display } : {}),
    text, profile: profileText(text.value.value),
  };
}

/**
 * tellraw・title のテキストが BE の rawtext 1つで表せるか。
 * nbt 成分は値の読み出しが要るためランタイムで実行する（nbt-text.ts）。読めない値や、ほかに BE にない成分があれば unsupported。
 * keybind・object は BE にないため unsupported。
 * 書式・クリック・ホバーの欠落は rawtext.ts が警告にする。
 */
export function assessText(input: CapabilityInput): CapabilityResult<TextCommandPlan> {
  if (input.status === "invalid") return invalidCapability(input);
  const plan = textCommandPlan(input.ir);
  if (!plan) return { status: "unsupported", reason: "tellraw・title のテキストの解析結果がない", warnings: [], requiredContext: [] };
  const { kinds } = plan.profile;
  if (kinds.has("nbt")) {
    let ir = input.ir;
    while (ir.command?.run) ir = ir.command.run;
    const result = nbtTextRuntime.assess({ status: "parsed", ir });
    // ランタイムの族は native を返さない
    return result.status === "native" ? { ...result, value: plan } : result;
  }
  if (kinds.has("keybind")) return { status: "unsupported", reason: "keybind は BE の rawtext にない", warnings: [], requiredContext: [] };
  if (kinds.has("object")) return { status: "unsupported", reason: "object のテキストは BE の rawtext にない", warnings: [], requiredContext: [] };
  if (plan.command === "tellraw" && plan.profile.styles.has("click")) return {status: "runtime", reason: "クリック付き tellraw はフォームを使う", warnings: [], requiredContext: ["executor"]};
  const context = kinds.has("score") || kinds.has("selector") ? ["executor", "scores"] : [];
  return { status: "native", reason: "BE の rawtext にある成分だけからなる", warnings: [], requiredContext: context, value: plan };
}
