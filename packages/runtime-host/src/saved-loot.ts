import { world, type Block } from "@minecraft/server";
import { containerLockKey, dimensionId, rollLoot, type Position, type RuntimeState } from "@je2be/core/host";
import { attempt } from "./host-result.ts";
import { bedrockDimension } from "./native.ts";

// Containers saved with a loot table of a data pack (#1132). Java fills them when something first touches them, and Bedrock
// has no such table. The pack fills each one once, as soon as its chunk is loaded and before the commands of that tick.

const prefix = "je2be:saved_loot:";
/** A tick that loads many chunks must not exceed the time of a script turn. */
const perTick = 32;
type Save = (key: string, value: string) => void;
interface Waiting { dimension: string; position: Position; table: string }

const pending = new Map<string, Waiting>();
let save: Save = () => {};

/** `filled` are the containers that this world has filled already. */
export function setSavedLoot(tables: Iterable<[string, string]>, filled: Iterable<string>, store: Save): void {
  const done = new Set(filled);
  save = store;
  pending.clear();
  for (const [key, table] of tables) {
    const [dimension, ...at] = key.split(" ");
    if (!done.has(key)) pending.set(key, {dimension: bedrockDimension(dimension!), position: at.map(Number) as Position, table});
  }
}
export function* storedSavedLoot(): Generator<string> {
  for (const id of world.getDynamicPropertyIds()) if (id.startsWith(prefix)) yield id.slice(prefix.length);
}
/** Stop holding the containers back, when the runtime stops. They are filled at the next start. */
export function releaseSavedLoot(): void { pending.clear(); }

function fill({dimension, position, table}: Waiting, block: Block, state: RuntimeState): string | undefined {
  const container = block.getComponent("minecraft:inventory")?.container;
  // Something replaced the block before its chunk was seen.
  if (!container) return;
  const stacks = rollLoot(state, table, {dimension, position: position.map(n => n + 0.5) as Position, rotation: [0, 0], anchor: "feet"});
  if (typeof stacks === "string") return stacks;
  // A hopper may have put something in since. Java fills the container first and keeps both.
  const empty = container.emptySlotsCount === container.size;
  const result = state.host?.itemCommand?.({kind: empty ? "lootFill" : "lootInsert", dimension, position, stacks});
  return result?.success ? undefined : result?.error ?? "the host cannot write containers";
}

export function fillSavedLoot(state: RuntimeState): void {
  let left = perTick;
  for (const [key, waiting] of pending) {
    const [x, y, z] = waiting.position;
    const block = attempt(() => world.getDimension(waiting.dimension).getBlock({x, y, z}));
    if (!block.ok || !block.value) continue;
    const at = block.value, filled = attempt(() => fill(waiting, at, state));
    const problem = filled.ok ? filled.value : filled.error.message;
    if (problem) console.warn(`[je2be] loot table ${waiting.table} of the container at ${key}: ${problem}`);
    pending.delete(key);
    save(prefix + key, "1");
    if (!--left) return;
  }
}

/** A player who is faster than the start of the runtime must not find the container empty. */
export function registerSavedLoot(): void {
  const hold = (event: {block: Block; cancel: boolean}) => {
    if (!pending.size) return;
    const {dimension, location: {x, y, z}} = event.block;
    if (pending.has(containerLockKey(dimensionId(dimension.id), [x, y, z]))) event.cancel = true;
  };
  world.beforeEvents.playerInteractWithBlock.subscribe(hold);
  world.beforeEvents.playerBreakBlock.subscribe(hold);
}
