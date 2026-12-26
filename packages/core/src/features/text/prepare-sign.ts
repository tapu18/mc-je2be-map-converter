// Conversion only: sign click commands need the parser and rewriter (#589).
import { isEarlierJavaRelease } from "../../command/java-release.ts";
import type { CommandIR } from "../../command/parser.ts";
import type { RewriteContext } from "../../command/rewrite.ts";
import { vinePart } from "../block/vine.ts";
import { compileSignClicks, signFacing } from "./sign-click.ts";
import { compileSignPlacement } from "./sign.ts";

type SignCompilation = ReturnType<typeof compileSignPlacement>;

/** Attach the BE placement and fixed click commands to a `setblock` of a sign. */
export function prepareSignPlacement(ir: CommandIR, ctx: RewriteContext): SignCompilation | undefined {
  const result = ir.command?.run ? prepareSignPlacement(ir.command.run, ctx) : compileSignPlacement(ir.command, ctx);
  const block = ir.command?.nodes[1]?.value;
  if (result && "placement" in result) {
    if (ir.command?.name === "setblock" && block?.kind === "block") {
      if (block.nbt?.type === "compound") {
        const fields = block.nbt.value, flag = fields.get("allow_op_features");
        const version = ctx.sourceVersion ?? ctx.parser.options.version;
        // Java before 26.3 has no gate; 26.3 runs clicks only for signs with allow_op_features.
        const allowOpFeatures = (!!version && isEarlierJavaRelease(version, "26.3")) || (flag?.type === "byte" && flag.value !== 0);
        const compiled = compileSignClicks(fields, ctx.parser.options.textFormat, ctx, allowOpFeatures);
        result.warnings.push(...compiled.issues);
        const facing = signFacing(block.id, { ...ctx.blockDefaults(block.id), ...block.states });
        if (compiled.clicks && facing) result.placement.clicks = { id: result.placement.id, ...compiled.clicks, ...facing };
        else if (compiled.clicks) result.warnings.push("看板の向きを読めないためクリック命令を登録しない");
      }
      block.sign = result.placement;
    }
    for (const step of ir.context) {
      if ((step.kind !== "if" && step.kind !== "unless") || step.nodes[0]?.name !== "block") continue;
      const predicate = step.nodes[2]?.value;
      if (predicate?.kind !== "block" || predicate.nbt || predicate.tag || vinePart(predicate.id)) continue;
      const mapped = ctx.mappings.blockPredicate(predicate.id, predicate.states);
      if (mapped.status === "mapped") predicate.bedrockPredicate = mapped.target;
    }
  }
  return result;
}
