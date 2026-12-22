import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { findEntity, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";

type RandomCommand = { kind: "draw"; roll: boolean; min: number; max: number } | { kind: "resetAll" };

const INT_MIN = -2_147_483_648;
const INT_MAX = 2_147_483_647;

/** The runtime's form of a `random` command, or why it has none. */
function readRandom(ir: CommandIR): RandomCommand | { reason: string } {
  const nodes = ir.command?.name === "random" ? ir.command.nodes : [];
  const [action, target, option] = nodes;
  if (action?.name === "reset") {
    // Without a named sequence or a seed there is nothing to reproduce: the runtime keeps no sequences.
    return target?.kind === "literal" && target.name === "*" && !option ? { kind: "resetAll" }
      : { reason: target?.kind === "literal" ? "sequence seed" : "named sequence" };
  }
  const range = target?.value;
  if (action?.name !== "value" && action?.name !== "roll" || range?.kind !== "range") return { reason: "unsupported random form" };
  // A named sequence repeats the same values from the world seed and its ID, which BE cannot reproduce.
  if (option) return { reason: "named sequence" };
  return { kind: "draw", roll: action.name === "roll", min: range.range.min ?? INT_MIN, max: range.range.max ?? INT_MAX };
}

/** The name Java shows for a command's source. A source without an entity is taken to be a command block. */
function sourceName(state: RuntimeState, context: ExecutionContext): string {
  const entity = context.executor === undefined ? undefined : findEntity(state.host, context.executor);
  if (!entity) return "@";
  return entity.name || entity.type.replace(/^.*:/, "").split("_").map(word => word.slice(0, 1).toUpperCase() + word.slice(1)).join(" ");
}

/**
 * `random value|roll <range>` and `random reset *` (#947). BE has no such command. The values come from the host's
 * random source, so they are uniform over the range but not Java's. Measured on Java 26.3
 * (docs/findings/05-コマンドの意味の違い/947-random.md): a range of one value, or one wider than an int, fails, and
 * `roll` tells every player the value while `value` tells only the source, which the runtime leaves out.
 */
export const randomRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const random = input.status === "parsed" ? readRandom(input.ir) : { reason: "unsupported random form" };
    return "reason" in random ? { status: "unsupported", reason: random.reason, warnings: [], requiredContext: [] }
      : { status: "runtime", reason: "random", warnings: [], requiredContext: [] };
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const random = readRandom(ir);
    if ("reason" in random) return { success: false, error: "not a runtime random command" };
    // Java's result is the number of sequences it reset.
    if (random.kind === "resetAll") return { success: true, result: 0 };
    const { min, max, roll } = random;
    const span = max - min;
    if (span < 1) return { success: false, error: "the range of the random value is too small" };
    if (span >= INT_MAX) return { success: false, error: "the range of the random value is too large" };
    const result = min + Math.floor((state.host?.random?.() ?? Math.random()) * (span + 1));
    if (roll) state.host?.broadcast?.(`${sourceName(state, context)} rolled ${result} (from ${min} to ${max})`);
    return { success: true, result };
  },
};
