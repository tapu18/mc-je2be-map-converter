import { system, world, type Player, type Vector3 } from "@minecraft/server";
import { bedrockSignFacing, deserializeCommandIR, dimensionId, signClickKey, signSideFacing, type ExecutionContext, type Position, type SignClicks, type SignClickTable } from "@je2be/core/host";
import { followWrite } from "./block-writes.ts";
import type { RuntimeSession } from "./host.ts";
import type { StartupQueue } from "./startup-queue.ts";
import { budgetFailure, launchDeadline } from "./tick-budget.ts";

const prefix = "je2be:sign_click:";
type Save = (key: string, value: string | undefined) => void;

/**
 * Placed signs from the converter plus the changes of this world. A change is stored in a dynamic property per position
 * ("null" removes a converted entry), so it survives a restart.
 */
export class SignClickRegistry {
  private readonly initial: ReadonlySet<string>;
  private readonly clicks: Map<string, SignClicks>;
  private readonly save: Save;
  constructor(initial: SignClickTable, stored: Iterable<[string, string]>, save: Save) {
    this.initial = new Set(initial.map(([key]) => key));
    this.clicks = new Map(initial);
    this.save = save;
    for (const [key, value] of stored) {
      const clicks = JSON.parse(value) as SignClicks | null;
      if (clicks) this.clicks.set(key, clicks); else this.clicks.delete(key);
    }
  }
  get size(): number { return this.clicks.size; }
  keys(): IterableIterator<string> { return this.clicks.keys(); }
  get(key: string): SignClicks | undefined { return this.clicks.get(key); }
  set(key: string, clicks: SignClicks | undefined): void {
    if (!clicks && !this.clicks.has(key)) return;
    if (clicks) this.clicks.set(key, clicks); else this.clicks.delete(key);
    this.save(prefix + key, clicks ? JSON.stringify(clicks) : this.initial.has(key) ? "null" : undefined);
  }
}

let registry: SignClickRegistry | undefined;
export function setSignClickRegistry(value: SignClickRegistry | undefined): void { registry = value; }
export function* storedSignClicks(): Generator<[string, string]> {
  for (const id of world.getDynamicPropertyIds()) {
    const value = id.startsWith(prefix) ? world.getDynamicProperty(id) : undefined;
    if (typeof value === "string") yield [id.slice(prefix.length), value];
  }
}
/** A sign placement replaces the clicks at its position; a sign without clicks clears them. */
export function placedSignClicks(dimension: string, position: Position, clicks: SignClicks | undefined): void {
  registry?.set(signClickKey(dimensionId(dimension), position), clicks);
}
/** Another block is at the position now. */
export function forgetSignClicks(dimension: string, {x, y, z}: Vector3): void { placedSignClicks(dimension, [x, y, z], undefined); }
/** Follow the clicks through a delegated block write (#1199). Call the result after the command. */
export function trackSignClicks(dimension: string, origin: Position | undefined, command: string): (() => void) | undefined {
  const signs = registry;
  return signs && followWrite<SignClicks>({
    get size() { return signs.size; }, keys: () => signs.keys(), get: key => signs.get(key), drop: key => signs.set(key, undefined),
    copy: (key, clicks) => signs.set(key, clicks), blockType: clicks => clicks.id,
  }, dimension, origin, command);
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
  const timeExpired = launchDeadline(Date.now());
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
    const clicks = registry.get(signClickKey(dimension, position));
    if (!clicks || block.typeId !== clicks.id) return;
    // Java uses the item first when the player sneaks with an item in hand.
    if (player.isSneaking && event.itemStack) return;
    // A command can turn the sign and keep its block entity (#1348).
    const facing = bedrockSignFacing(block.permutation.getAllStates()) ?? clicks;
    const lines = clicks[signSideFacing(facing, position, [player.location.x, player.location.z])];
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
