import { world } from "@minecraft/server";
import { deserializeCommandIR, SKIPPED, watchEffectGive, type CommandIR, type ChainOrder, type RuntimeChain, type RuntimeChainBlock, type ExecutionContext, type Position, type Rotation, type CommandResult } from "@je2be/core/host";
import { bedrockDimension, type RuntimeSession } from "./host.ts";
import { throwOnBudget, tickDeadline } from "./tick-budget.ts";

type LoadedBlock = Omit<RuntimeChainBlock, "command"> & { ir?: CommandIR };
type LoadedChain = { dimension: string; blocks: LoadedBlock[]; commands: ReadonlyMap<string, string>; deferred: boolean; order?: ChainOrder };

const rotations: Record<RuntimeChainBlock["facing"], Rotation> = {
  south: [0, 0], west: [90, 0], north: [180, 0], east: [-90, 0], up: [0, -90], down: [0, 90],
};

export function loadChains(data: Record<string, RuntimeChain> | undefined): Map<string, LoadedChain> {
  return new Map(Object.entries(data ?? {}).map(([id, chain]) => {
    const blocks = chain.blocks.map(({command, ...block}) => {
      if (command === undefined) return block;
      const decoded = deserializeCommandIR(command);
      if (!decoded.ok) throw Error(`chain ${id}: ${decoded.diagnostic}`);
      return {...block, ir: decoded.document.ir};
    });
    return [id, {dimension: chain.dimension, blocks, commands: new Map(chain.nativeCommands), deferred: chain.deferred === true, ...(chain.order ? {order: chain.order} : {})}];
  }));
}

/**
 * `restricted` runs inside the launcher callback and leaves delegated commands unknown.
 * `writable` runs a queued chain after the tick's command blocks and delegates synchronously.
 * Throws a `BudgetError` when a block exceeds a safety budget: the rest of the tick would commit a partial state (#873).
 */
export function executeChain(session: RuntimeSession, chain: LoadedChain, launch: ExecutionContext, mode: "restricted" | "writable" = "restricted"): CommandResult {
  const timeExpired = tickDeadline(Date.now());
  const run = (ir: CommandIR, native: string | undefined, context: ExecutionContext): CommandResult => {
    if (mode === "restricted") {
      if (native !== undefined) return session.deferChainCommand(ir.source, native, context);
      const result = session.executeRestricted(ir, context, chain.commands, timeExpired);
      throwOnBudget(ir.source, result);
      return result;
    }
    if (native !== undefined) {
      const settle = ir.command && watchEffectGive(session.state, ir.command, ir.source, context, true);
      const reported = session.executeNativeNow(native, context);
      return settle && !("status" in reported) ? settle(reported) : reported;
    }
    const result = session.execute(ir, context, chain.commands, {timeExpired});
    if (result.status !== "executed") throw Error(`${ir.source}: ${JSON.stringify(result)}`);
    if (!result.projection.ok) throw Error(`score projection failed for ${result.projection.target}: ${result.projection.error.message}`);
    throwOnBudget(ir.source, result.core);
    return result.core;
  };
  const dimension = world.getDimension(bedrockDimension(chain.dimension));
  const skipped = {success: false, error: "command block did not run"} as const;
  let previous: CommandResult = skipped;
  let head: CommandResult = skipped;
  for (const [index, block] of chain.blocks.entries()) {
    const {pos: [x, y, z], ir, native} = block;
    if (mode === "writable") session.checkTickTime(`chain block ${chain.dimension} ${block.pos.join(" ")}`);
    if (index > 0) {
      if (!dimension.isChunkLoaded({x, y, z})) break;
      const current = dimension.getBlock({x, y, z});
      if (!current || current.typeId !== "minecraft:chain_command_block") break;
      if (!block.auto && !current.getRedstonePower()) { previous = skipped; continue; }
      if (block.conditional && ("status" in previous || !previous.success)) { previous = skipped; continue; }
    }
    // Each original Java command block has its own center and orientation.
    const position: Position = [x + 0.5, y + 0.5, z + 0.5];
    const context = {...launch, position, rotation: rotations[block.facing]};
    previous = ir ? run(ir, native, context) : skipped;
    if (index === 0) head = previous;
    if (!("status" in previous) && !previous.success && (previous.error.startsWith("unsupported") || previous.error.startsWith(SKIPPED))) {
      console.warn(`[je2be] chain block ${chain.dimension} ${block.pos.join(" ")}: ${previous.error}`);
    }
  }
  // The physical head's comparator observes the head command's result.
  return head;
}
