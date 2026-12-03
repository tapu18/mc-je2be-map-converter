// Conversion only: the parser and rewriter must never enter the game bundle.
import { compileModifier, entityConditionRejection, entityStorePathRejection } from "../../runtime/execute-steps.ts";
import { entitySelectorNbtRejection } from "../entity_nbt/selector.ts";
import type { ExecutionHost } from "../../runtime/context.ts";
import { evaluatesInRuntime } from "../../runtime/command.ts";
import { normalizeCommandIR } from "../../command/normalize-command.ts";
import { toCommandIR, type CommandIR } from "../../command/parser.ts";
import { rewriteNativeCommand, type RewriteContext } from "../../command/rewrite.ts";
import { serializeCommandIR } from "../../command/ir-codec.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import type { ClickChoice } from "./click.ts";
import { profileText } from "./components.ts";

const string = (t: NbtTag | undefined) => t?.type === "string" ? t.value : undefined;
// #415 measured these Java operator commands; other permission mappings remain unsupported.
const operatorClickCommands = new Set(["function", "setblock", "execute"]);
const unavailable = () => ({success: false, error: "conversion host"} as const);
const conversionHost: ExecutionHost = {
  entities: () => [], relatedEntities: () => [], readBlock: () => undefined,
  writeEntityTransform: unavailable, blockNbtStore: unavailable, matchBlock: () => undefined,
};
function contextProblem(ir: CommandIR, ctx: RewriteContext): string | undefined {
  const selector = entitySelectorNbtRejection(ir);
  if (selector) return selector;
  for (const step of ir.context) {
    // Block predicates need additional native delegates; a click choice carries only its terminal delegate.
    if ((["if", "unless"].includes(step.kind) && ["block", "blocks"].includes(step.nodes[0]?.name ?? ""))
      || !compileModifier(step, conversionHost, ctx.parser.options.textFormat)) return `execute ${step.kind} ${step.nodes[0]?.name ?? ""}`;
    const reason = entityConditionRejection(step) ?? entityStorePathRejection(step);
    if (reason) return reason;
  }
}


export function prepareClickText(ir: CommandIR, ctx: RewriteContext, depth = 0): string[] {
  if (ir.command?.run) return prepareClickText(ir.command.run, ctx, depth);
  if (ir.command?.name !== "tellraw") return [];
  const value = ir.command.nodes.find(n => n.value?.kind === "text")?.value;
  if (value?.kind !== "text" || !profileText(value.value).styles.has("click")) return [];
  const issues: string[] = [], choices: ClickChoice[] = [], hints = new Set<string>();
  const version = ctx.sourceVersion ?? ctx.parser.options.version!;
  // Static labels preserve inherited click events across extra and array components.
  const walk = (tag: NbtTag, inherited?: NbtTag): void => {
    if (tag.type === "list") {
      const head = tag.value[0];
      const event = head?.type === "compound" ? head.value.get("click_event") ?? head.value.get("clickEvent") ?? inherited : inherited;
      tag.value.forEach((child, i) => walk(child, i ? event : inherited)); return;
    }
    if (tag.type === "compound" && tag.value.size === 1 && tag.value.has("")) return walk(tag.value.get("")!, inherited);
    const c = tag.type === "compound" ? tag.value : undefined;
    const event = c?.get("click_event") ?? c?.get("clickEvent") ?? inherited;
    const label = c ? string(c.get("text")) : string(tag);
    if (event?.type === "compound" && label) {
      const action = string(event.value.get("action"));
      const source = string(event.value.get("command")) ?? string(event.value.get("value"));
      if (action !== "run_command") {
        const hint = source ?? string(event.value.get("url")) ?? string(event.value.get("page"));
        if (hint) hints.add(hint);
        issues.push(`クリック ${action ?? "不明"} は再現できない${hint ? `: ${hint}` : ""}`);
      } else if (!source || depth >= 4) issues.push("クリック命令が空、または入れ子が深すぎる");
      else {
        const command = source.replace(/^\//, "");
        const parsed = ctx.parser.parse(command);
        const normalized = parsed.ok ? normalizeCommandIR(toCommandIR(command, parsed.nodes), version) : undefined;
        const name = command.split(/\s/)[0]!;
        const problem = normalized?.ok ? contextProblem(normalized.ir, ctx) : undefined;
        if (!normalized?.ok || (name !== "trigger" && !operatorClickCommands.has(name))) issues.push(`クリック命令の構文・権限を再現できない: ${source}`);
        else if (problem) issues.push(`クリック命令の文脈を再現できない: ${source} (${problem})`);
        else {
          const nestedIssues = prepareClickText(normalized.ir, ctx, depth + 1);
          issues.push(...nestedIssues);
          const rewritten = rewriteNativeCommand(command, ctx);
          // Runtime commands (including function/trigger) need no native delegate.
          const runtime = evaluatesInRuntime(normalized.ir);
          if (!runtime && rewritten.status !== "rewritten" && rewritten.status !== "unchanged") issues.push(`クリック命令を変換できない: ${source}`);
          else choices.push({label, permission: name === "trigger" ? "trigger" : "operator", command: serializeCommandIR({grammarVersion: version, textFormat: ctx.parser.options.textFormat, ir: normalized.ir}),
            ...((rewritten.status === "rewritten" || rewritten.status === "unchanged") ? {native: rewritten.command} : {})});
        }
      }
    } else if (event && event.type !== "compound") issues.push("クリックイベントは compound が必要");
    else if (event && c && !label && [...profileText(tag).kinds].some(kind => kind !== "text" && kind !== "empty")) issues.push("動的なクリックラベルはフォームに再現できない");
    const extra = c?.get("extra");
    if (extra?.type === "list") extra.value.forEach(child => walk(child, event));
    const args = c?.get("with");
    if (args?.type === "list") args.value.forEach(child => walk(child, event));
  };
  walk(value.value);
  const textNode = ir.command.nodes.find(n => n.value === value)!;
  const chat = rewriteNativeCommand(`tellraw @s ${ir.source.slice(textNode.start, textNode.end)}`, ctx);
  if (chat.status === "rewritten" || chat.status === "unchanged") {
    const raw = JSON.parse(chat.command.slice("tellraw @s ".length)) as {rawtext: {text?: string}[]};
    for (const hint of hints) raw.rawtext.push({text: "\n" + hint});
    value.clicks = {chat: "tellraw @s " + JSON.stringify(raw), choices};
  }
  else issues.push("クリック本文を rawtext に変換できない");
  return [...new Set(issues)];
}
