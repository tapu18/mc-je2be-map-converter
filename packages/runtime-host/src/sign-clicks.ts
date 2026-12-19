import { system, world, type Player } from "@minecraft/server";
import { deserializeCommandIR, dimensionId, signClickKey, signSideFacing, type ExecutionContext, type SignClicks, type SignClickTable } from "@je2be/core/host";
import type { Properties } from "./persistence.ts";
import type { RuntimeSession } from "./host.ts";
import type { StartupQueue } from "./startup-queue.ts";
import { budgetFailure, tickDeadline } from "./tick-budget.ts";

const prefix = "je2be:sign_click:";

/**
 * Placed signs from the converter plus signs placed by converted `setblock`. A runtime placement is stored in a
 * dynamic property per position ("null" removes a converted entry), so it survives a restart.
 */
export class SignClickRegistry {
  private readonly initial: Map<string, SignClicks>;
  private readonly properties: Properties;
  constructor(initial: SignClickTable, properties: Properties) {
    this.initial = new Map(initial);
    this.properties = properties;
  }

  get(dimension: string, position: readonly [number, number, number]): SignClicks | undefined {
    const key = signClickKey(dimension, position);
    const stored = this.properties.get(prefix + key);
    if (typeof stored === "string") return JSON.parse(stored) as SignClicks | null ?? undefined;
    return this.initial.get(key);
  }

  /** A sign placement replaces the clicks at its position; a sign without clicks clears them. */
  place(dimension: string, position: readonly [number, number, number], clicks: SignClicks | undefined): void {
    const key = signClickKey(dimension, position);
    if (clicks) this.properties.set(prefix + key, JSON.stringify(clicks));
    else this.properties.set(prefix + key, this.initial.has(key) ? "null" : undefined);
  }
}

let registry: SignClickRegistry | undefined;
export function setSignClickRegistry(value: SignClickRegistry | undefined): void { registry = value; }
export function placedSignClicks(dimension: string, position: readonly [number, number, number], clicks: SignClicks | undefined): void {
  registry?.place(dimension, position, clicks);
}

/**
 * Java (#589): the facing side's root click commands run in line order as the player, at the sign center with rotation
 * 0 0 and gamemaster permission. A failed line does not stop the next one. Commands were fixed by the converter.
 * A line stopped by a safety budget is reported and fails; the lines of one click share a deadline (#873).
 */
export function runSignClick(session: RuntimeSession, player: Player, dimension: string, position: readonly [number, number, number], lines: SignClicks["front"]): number {
  const context: ExecutionContext = {
    executor: player.id, position: [position[0] + 0.5, position[1] + 0.5, position[2] + 0.5], rotation: [0, 0],
    dimension, anchor: "feet",
  };
  const timeExpired = tickDeadline(Date.now());
  let ran = 0;
  for (const line of lines) {
    const decoded = deserializeCommandIR(line.command);
    if (!decoded.ok) continue;
    const ir = decoded.document.ir;
    const result = session.execute(ir, context, line.native === undefined ? undefined : new Map([[ir.source, line.native]]), {timeExpired});
    if (result.status === "inconsistent" || result.status === "unknown-native") break;
    const failure = budgetFailure(result.core);
    if (failure !== undefined) console.warn(`[je2be] sign click ${dimension} ${position.join(" ")}: ${ir.source}: ${failure}`);
    ran++;
  }
  return ran;
}

/** Cancel BE sign editing for a registered side and run its commands after the read-only event. */
export function registerSignClicks(session: () => RuntimeSession | undefined, startup: StartupQueue): void {
  world.beforeEvents.playerInteractWithBlock.subscribe(event => {
    if (!event.isFirstEvent || !registry) return;
    const {block, player} = event;
    const dimension = dimensionId(block.dimension.id);
    const position = [block.x, block.y, block.z] as const;
    const clicks = registry.get(dimension, position);
    if (!clicks || block.typeId !== clicks.id) return;
    // Java uses the item first when the player sneaks with an item in hand.
    if (player.isSneaking && event.itemStack) return;
    const lines = clicks[signSideFacing(clicks, position, [player.location.x, player.location.z])];
    if (!lines.length) return;
    event.cancel = true;
    const dimensionType = block.dimension.id, location = block.location;
    const click = () => {
      const current = session();
      if (!current?.isConsistent || !player.isValid) return;
      // The block may change between the event and this tick.
      if (world.getDimension(dimensionType).getBlock(location)?.typeId !== clicks.id) return;
      try { runSignClick(current, player, dimension, position, lines); }
      catch (error) { console.warn(`[je2be] sign click: ${String(error)}`); }
    };
    system.run(() => { if (session()) click(); else startup.defer(click); });
  });
}
