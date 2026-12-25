// Conversion only: the parser and rewriter must never enter the game bundle.
import { compileModifier, entityConditionRejection, entityStorePathRejection } from "../../runtime/execute-steps.ts";
import { executorKinds, followExecutor } from "../../runtime/executor-kinds.ts";
import { noAiRejection } from "../entity_nbt/fields.ts";
import { entitySelectorNbtRejection } from "../entity_nbt/selector.ts";
import type { ExecutionHost } from "../../runtime/context.ts";
import { evaluatesInRuntime } from "../../runtime/command.ts";
import { runtimeCommandRejection } from "../../runtime/runtime-command.ts";
import { normalizeCommandIR } from "../../command/normalize-command.ts";
import { toCommandIR, type CommandIR } from "../../command/parser.ts";
import { rewriteNativeCommand, type RewriteContext } from "../../command/rewrite.ts";
import { serializeCommandIR } from "../../command/ir-codec.ts";
import type { NbtTag } from "../../nbt/nbt.ts";
import type { ClickChoice } from "./click.ts";
import { profileText } from "./components.ts";
import { clickChat, nbtTextRuntime } from "./nbt-text.ts";

const string = (t: NbtTag | undefined) => t?.type === "string" ? t.value : undefined;
// #415 measured these Java operator commands; other permission mappings remain unsupported.
const operatorClickCommands = new Set(["function", "setblock", "execute"]);
const unavailable = () => ({success: false, error: "conversion host"} as const);
const conversionHost: ExecutionHost = {
  entities: () => [], relatedEntities: () => [], readBlock: () => undefined,
  writeEntityTransform: unavailable, blockNbtStore: unavailable, readBlockNbt: () => undefined, editBlockNbt: unavailable, matchBlock: () => undefined,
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


export type CompiledClickCommand =
  | {name: string; ir: CommandIR; command: string; native?: string; nested: string[]}
  | {issues: string[]};

/** Compile one fixed click command. Only converter-validated IR and its terminal native delegate reach the host. */
export function compileClickCommand(source: string, ctx: RewriteContext, depth: number, allowed: (name: string) => boolean): CompiledClickCommand {
  const version = ctx.sourceVersion ?? ctx.parser.options.version!;
  const command = source.replace(/^\//, "");
  const parsed = ctx.parser.parse(command);
  const normalized = parsed.ok ? normalizeCommandIR(toCommandIR(command, parsed.nodes), version, ctx.blockDefaults) : undefined;
  const name = command.split(/\s/)[0]!;
  if (!normalized?.ok || !allowed(name)) return {issues: [`クリック命令の構文・権限を再現できない: ${source}`]};
  const problem = contextProblem(normalized.ir, ctx);
  if (problem) return {issues: [`クリック命令の文脈を再現できない: ${source} (${problem})`]};
  // The player who clicks runs the command.
  if (followExecutor(normalized.ir, executorKinds.player).noAi.length) return {issues: [`クリック命令を変換できない: ${source} (${noAiRejection})`]};
  const nested = prepareClickText(normalized.ir, ctx, depth + 1);
  const rewritten = rewriteNativeCommand(command, ctx);
  // Runtime commands (including function/trigger) need no native delegate.
  const native = rewritten.status === "rewritten" || rewritten.status === "unchanged" ? rewritten.command : undefined;
  let terminal = normalized.ir;
  while (terminal.command?.name === "return" && terminal.command.run) terminal = terminal.command.run;
  // The runtime fails these instead of delegating them (#771).
  const owned = runtimeCommandRejection(terminal);
  if (owned) return {issues: [...nested, `クリック命令を変換できない: ${source} (${owned})`]};
  if (!evaluatesInRuntime(normalized.ir) && native === undefined) return {issues: [...nested, `クリック命令を変換できない: ${source}`]};
  return {name, ir: normalized.ir, nested, command: serializeCommandIR({grammarVersion: version, textFormat: ctx.parser.options.textFormat, ir: normalized.ir}), ...(native !== undefined ? {native} : {})};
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
        issues.push(`クリック ${action ?? "不明"} は再現できない${hint ? `（チャットに文字で表示する）: ${hint}` : ""}`);
      } else if (!source || depth >= 4) issues.push("クリック命令が空、または入れ子が深すぎる");
      else {
        const compiled = compileClickCommand(source, ctx, depth, name => name === "trigger" || operatorClickCommands.has(name));
        if ("issues" in compiled) issues.push(...compiled.issues);
        if ("command" in compiled) {
          issues.push(...compiled.nested);
          choices.push({label, permission: compiled.name === "trigger" ? "trigger" : "operator", command: compiled.command, ...(compiled.native !== undefined ? {native: compiled.native} : {})});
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
  if (profileText(value.value).kinds.has("nbt")) {
    value.clicks = {choices, ...(hints.size && {hints: [...hints]})};
    const result = nbtTextRuntime.assess({status: "parsed", ir});
    if (result.status !== "runtime") {
      delete value.clicks;
      issues.push(`クリック本文を rawtext に変換できない（${result.reason}）`);
    }
  } else {
    const chat = clickChat(value.value, [...hints]);
    if ("chat" in chat) value.clicks = {...chat, choices};
    else issues.push("クリック本文を rawtext に変換できない");
  }
  return [...new Set(issues)];
}
