import type { CommandIR } from "../../command/parser.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import type { ExecutionResult } from "../../runtime/index.ts";

type TimeQuery = "gametime" | "daytime" | "day";

function readTimeQuery(ir: CommandIR): TimeQuery | undefined {
  const command = ir.command;
  if (command?.name !== "time" || command.nodes.length !== 2 || command.nodes[0]?.name !== "query") return;
  const option = command.nodes[1]!;
  if (option.kind !== "literal") return;
  return option.name === "gametime" || option.name === "daytime" || option.name === "day" ? option.name : undefined;
}

const intMax = 2_147_483_647;

/**
 * `time query gametime|daytime|day` (#737). BE's `runCommand` returns only the success count, so a delegated query
 * stores 1. The runtime answers instead:
 * - gametime is the runtime's logical tick, the clock `schedule` counts on. It is saved with the schedule state and
 *   resumes after a restart, so the gap between a query and a scheduled call matches the schedule delay even when BE
 *   ticks the world while the runtime is not running. It starts at 0 in a converted world, not at Java's game time.
 * - daytime and day read BE's world time through the host.
 */
export const timeQueryRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const runtime = input.status === "parsed" && readTimeQuery(input.ir) !== undefined;
    return {status: runtime ? "runtime" : "unsupported", reason: "time query", warnings: [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR): ExecutionResult {
    const query = readTimeQuery(ir);
    if (!query) return {success: false, error: "not a runtime time query"};
    if (query === "gametime") return {success: true, result: state.schedule.tick % intMax};
    const time = state.host?.worldTime?.();
    if (!time) return {success: false, error: "world time host is unavailable"};
    // Java: daytime is dayTime % 24000, day is dayTime / 24000 % Integer.MAX_VALUE.
    return {success: true, result: query === "daytime" ? time.timeOfDay % 24000 : time.day % intMax};
  },
};
