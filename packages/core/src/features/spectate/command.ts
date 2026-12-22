import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";
import { selectOne } from "../entity/rotate.ts";

/** The warning for a line that starts spectating. */
export const spectateViewLoss = "spectate: BE に観戦の命令がないため、カメラを対象の目の位置と向きに合わせて近似する";

function readSpectate({command}: CommandIR) {
  if (command?.name !== "spectate") return;
  const argument = (name: string) => command.nodes.find(node => node.kind === "argument" && node.name === name);
  const [targetNode, playerNode] = [argument("target"), argument("player")];
  const target = entityTarget(targetNode?.value), player = entityTarget(playerNode?.value);
  if (targetNode && !target || playerNode && !player) return;
  return {target, player};
}

const fail = (error: string): ExecutionResult => ({success: false, error});

/**
 * `spectate` (#1137). BE has no such command: the host moves the player and the camera with the target until the runtime
 * or the player ends it. Results measured on Java 26.3: docs/findings/05-コマンドの意味の違い/1137-spectate.md.
 */
export const spectateRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const line = readSpectate(input.ir);
    if (!line) return {status: "unsupported", reason: "unsupported selector", warnings: [], requiredContext: []};
    return {status: "runtime", reason: "spectate", warnings: line.target ? [spectateViewLoss] : [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const line = readSpectate(ir);
    if (!line) return fail("not a runtime spectate");
    const spectate = state.host?.spectate;
    if (!spectate) return fail("unsupported spectate: host has no camera");
    const self = entityTarget({kind: "selector", selector: {variable: "s", arguments: []}})!;
    const player = selectOne(state, context, line.player ?? self);
    if ("success" in player) return player;
    if (player.type !== "minecraft:player") return fail("a player is required");
    const target = line.target && selectOne(state, context, line.target);
    if (target && "success" in target) return target;
    if (target?.id === player.id) return fail("cannot spectate yourself");
    if (player.gamemode !== "spectator") return fail("the player is not in spectator mode");
    // Java never sends markers to clients, so nothing can look through one.
    if (target?.type === "minecraft:marker") return fail("markers cannot be spectated");
    return spectate(player.id, target?.id);
  },
};
