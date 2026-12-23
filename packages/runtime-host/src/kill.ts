import { world, type Entity } from "@minecraft/server";
import { isFrame, removeFrame } from "./frames.ts";

/**
 * Types whose BE `kill` drops items Java's does not. BDS 1.26.66.1 drops an armor stand's equipment, but not the stand;
 * Java 26.3 drops neither (#709, `scenarios/datapack/kill-equipment-drops`). Removing the entity drops nothing.
 */
const dropless = new Set(["minecraft:armor_stand"]);
const pendingTag = "je2be_kill";
const dimensions = ["overworld", "nether", "the_end"];

/** Kill one entity as Java does: armor stands and frames are removed without drops, others run BE's `kill @s`. */
export function killEntity(entity: Entity): boolean {
  if (isFrame(entity)) {
    removeFrame(entity);
    return true;
  }
  if (dropless.has(entity.typeId)) {
    entity.remove();
    return true;
  }
  return entity.runCommand("kill @s").successCount > 0;
}

const plain = (id: string) => id.replace(/^minecraft:/, "");

/**
 * The target of a delegated BE `kill` that can select an armor stand, or with `frames` a frame, or undefined for one that runs as it is.
 * Player names and `@a`/`@p` select only players; a `type=` can exclude them.
 */
export function droplessKillTarget(command: string, frames = false): string | undefined {
  const match = /^kill(?: +(.+))?$/.exec(command.trim());
  if (!match) return;
  const target = match[1]?.trim() ?? "@s";
  if (!target.startsWith("@") || /^@[ap](?![\w])/.test(target)) return;
  const types = [...target.matchAll(/[[,]\s*type\s*=\s*(!?)\s*([^,\]\s]+)/g)].map(([, not, id]) => ({not: not === "!", id: id!}));
  const selected = ["armor_stand", ...frames ? ["je2be:item_frame", "je2be:glow_item_frame"] : []];
  if (!selected.some(type => types.every(({not, id}) => not !== (plain(id) === type)))) return;
  return target;
}

/**
 * Run a delegated `kill` whose target can include armor stands. BE selects the targets once, as its `kill` would,
 * by tagging them from `prefix` (the execution context, ending before `run`); each is then killed with `killEntity`.
 */
export function killTargets(source: { runCommand(command: string): unknown }, prefix: string, target: string): number {
  try {
    source.runCommand(`${prefix} as ${target} run tag @s add ${pendingTag}`);
  } catch (error) {
    for (const entity of tagged()) entity.removeTag(pendingTag);
    throw error;
  }
  let killed = 0;
  for (const entity of tagged()) {
    entity.removeTag(pendingTag);
    if (killEntity(entity)) killed++;
  }
  return killed;
}

function tagged(): Entity[] {
  return dimensions.flatMap(id => world.getDimension(id).getEntities({tags: [pendingTag]}));
}
