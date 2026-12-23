import { world, type Player } from "@minecraft/server";

// A player's experience (#550). The core computes Java's level and progress; Bedrock holds the level and whole points.

function player(id: string): Player | undefined {
  const entity = world.getEntity(id);
  return entity?.isValid && entity.typeId === "minecraft:player" ? entity as Player : undefined;
}

export function readExperience(id: string): {level: number; points: number} | undefined {
  const found = player(id);
  return found && {level: found.level, points: found.xpEarnedAtCurrentLevel};
}

/**
 * From nothing, the levels and then the points: `addLevels` keeps the fraction of the level and `addExperience` with
 * fewer points than the level needs stays in it (poc/experience/results.json).
 */
export function writeExperience(id: string, level: number, points: number): void {
  const found = player(id);
  if (!found) throw Error("player is unavailable");
  if (found.level === level && found.xpEarnedAtCurrentLevel === points) return;
  found.resetLevel();
  if (level) found.addLevels(level);
  if (points) found.addExperience(points);
  if (found.level !== level || found.xpEarnedAtCurrentLevel !== points) throw Error(`the player has level ${found.level} and ${found.xpEarnedAtCurrentLevel} points`);
}
