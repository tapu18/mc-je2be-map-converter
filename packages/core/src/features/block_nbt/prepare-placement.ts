// Conversion only: sign click commands need the parser and rewriter (#589).
import type { CommandIR } from "../../command/parser.ts";
import type { RewriteContext } from "../../command/rewrite.ts";
import { prepareSignPlacement } from "../text/prepare-sign.ts";
import { compileContainerPlacement, type Compiled } from "./placement.ts";

/** Attach the BE placement to a `setblock` that writes block NBT: a sign's text or a container's items. */
export function prepareBlockPlacement(ir: CommandIR, ctx: RewriteContext): (Compiled<unknown> & {kind: "sign" | "container"}) | undefined {
  const sign = prepareSignPlacement(ir, ctx);
  if (sign) return {...sign, kind: "sign"};
  if (ir.command?.run) return prepareBlockPlacement(ir.command.run, ctx);
  const container = compileContainerPlacement(ir.command, ctx);
  const block = ir.command?.nodes[1]?.value;
  if (container && "placement" in container && block?.kind === "block") block.container = container.placement;
  return container && {...container, kind: "container"};
}
