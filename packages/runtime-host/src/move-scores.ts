import { world, type Entity } from "@minecraft/server";
import type { RuntimeState } from "@je2be/core/host";

// Scores belong to an entity ID (`identityHolder`), so an entity that replaces another one must take them over (#970, #1200).

export type BoardScore = [objective: string, score: number];
/** The scores that BE keeps for an entity, including those of objectives outside the runtime. */
export function boardScores(entity: Entity): BoardScore[] {
  if (!entity.scoreboardIdentity) return [];
  return world.scoreboard.getObjectives().flatMap(objective => {
    const score = objective.hasParticipant(entity) ? objective.getScore(entity) : undefined;
    return score === undefined ? [] : [[objective.id, score] as BoardScore];
  });
}

/** Give the scores of the entity with the ID `old` to the entity that replaces it. The runtime's own values win over `board`. */
export function moveScores(old: string, board: readonly BoardScore[], copy: Entity, scores: RuntimeState["scores"]): void {
  for (const [id, score] of board) if (!scores.objectives.has(id)) world.scoreboard.getObjective(id)?.setScore(copy, score);
  for (const id of scores.objectives.keys()) {
    const score = scores.get(old, id);
    if (score === undefined) continue;
    // Undefined while the objective waits for its projection, which then writes this score too.
    world.scoreboard.getObjective(id)?.setScore(copy, score);
    scores.set(copy.id, id, score);
    scores.removeScore(old, id);
  }
}
