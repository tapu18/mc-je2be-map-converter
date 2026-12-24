// Conversion-only parsing entry points. The IR rewriter also runs in the game (#452).
import { toCommandIR, type CommandParser } from "./parser.ts";
import { normalizeCommandIR } from "./normalize-command.ts";
import { profileText } from "../features/text/components.ts";
import { rewriteIR, type RewriteIRContext, type RewriteResult } from "./rewrite-ir.ts";
export { rewriteSelector, rewriteSelectorString } from "./rewrite-ir.ts";
export type { RewriteIssue, RewriteResult, SelectorRewrite } from "./rewrite-ir.ts";
export interface RewriteContext extends RewriteIRContext { parser: CommandParser }

/** コマンド1つを BE のコマンドに書き換える */
export function rewriteCommand(source: string, ctx: RewriteContext): RewriteResult {
  return rewrite(source, ctx, false);
}

/** Rewrite just the terminal command. The runtime evaluates the Java execute/return frames itself and runs each of the `nativeCommandLines`. */
export function rewriteNativeCommand(source: string, ctx: RewriteContext): RewriteResult {
  return rewrite(source, ctx, true);
}

function rewrite(source: string, ctx: RewriteContext, terminalOnly: boolean): RewriteResult {
  const parsed = ctx.parser.parse(source);
  if (!parsed.ok) return { status: "invalid", message: parsed.error.message, position: parsed.error.position };
  let ir = toCommandIR(source, parsed.nodes);
  const sourceVersion = ctx.sourceVersion ?? ctx.parser.options.version;
  if (sourceVersion) {
    const normalized = normalizeCommandIR(ir, sourceVersion, ctx.blockDefaults);
    if (!normalized.ok) {
      const { reason, start, end } = normalized;
      return { status: "unsupported", issues: [{ severity: "unsupported", message: `${reason}（${start}–${end}文字目）` }] };
    }
    ir = normalized.ir;
  }
  if (!terminalOnly) {
    let textIR = ir;
    while (textIR.command?.run) textIR = textIR.command.run;
    const text = textIR.command?.name === "tellraw" && textIR.command.nodes.find(n => n.value?.kind === "text")?.value;
    if (text && text.kind === "text" && profileText(text.value).styles.has("click")) return {status: "unsupported", issues: [{severity: "unsupported", message: "クリック付き tellraw はフォームを使うランタイムで実行する"}]};
  }
  const head = [...parsed.nodes].reverse().find(node => node.jump === "root") ?? parsed.nodes[0]!;
  if (terminalOnly) {
    while (ir.command?.name === "return" && ir.command.run) ir = ir.command.run;
    if (!ir.command) {
      return {status: "unsupported", issues: [{severity: "unsupported", message: "委譲する末尾命令がない"}]};
    }
    ir = {source, context: [], command: ir.command};
  }
  return rewriteIR(ir, head, ctx, terminalOnly ? head.start : 0, terminalOnly);
}
