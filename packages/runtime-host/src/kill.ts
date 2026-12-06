import { world, type Entity } from "@minecraft/server";

/**
 * Types whose BE `kill` drops items Java's does not. BDS 1.26.66.1 drops an armor stand's equipment, but not the stand;
 * Java 26.3 drops neither (#709, `scenarios/datapack/kill-equipment-drops`). Removing the entity drops nothing.
 */
const dropless = new Set(["minecraft:armor_stand"]);
const pendingTag = "je2be_kill";
const dimensions = ["overworld", "nether", "the_end"];

/** Kill one entity as Java does: armor stands are removed without drops, others run BE's `kill @s`. */
export function killEntity(entity: Entity): boolean {
  if (dropless.has(entity.typeId)) {
    entity.remove();
    return true;
  }
  return entity.runCommand("kill @s").successCount > 0;
}

const armorStand = (id: string) => id === "armor_stand" || id === "minecraft:armor_stand";

/**
 * The target of a delegated BE `kill` that can select an armor stand, or undefined for one that runs as it is.
 * Player names and `@a`/`@p` select only players; a positive `type=` other than an armor stand excludes them.
 */
export function droplessKillTarget(command: string): string | undefined {
  const match = /^kill(?: +(.+))?$/.exec(command.trim());
  if (!match) return;
  const target = match[1]?.trim() ?? "@s";
  if (!target.startsWith("@") || /^@[ap](?![\w])/.test(target)) return;
  const types = [...target.matchAll(/[[,]\s*type\s*=\s*(!?)\s*([^,\]\s]+)/g)].map(([, not, id]) => ({not: not === "!", id: id!}));
  if (types.some(({not, id}) => not === armorStand(id))) return;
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
