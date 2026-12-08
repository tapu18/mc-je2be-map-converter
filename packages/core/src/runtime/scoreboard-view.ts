import type { Scoreboard } from "./scores.ts";

/** A plain copy of every saved part of a scoreboard, for comparing two scoreboards (its fields are private, #573). */
export function scoreboardView(scores: Scoreboard) {
  const sorted = <T>(entries: Iterable<[string, T]>) => [...entries].sort(([a], [b]) => a.localeCompare(b));
  return {
    objectives: sorted([...scores.objectives].map(([id, values]) => [id, sorted(values)] as [string, [string, number][]])),
    triggers: sorted([...scores.triggers].map(([id, holders]) => [id, [...holders].sort()] as [string, string[]])),
    eventCriteria: sorted(scores.eventCriteria),
    displayNames: sorted(scores.displayNames),
    displaySlots: sorted(scores.displaySlots),
    playerNames: sorted([...scores.playerNames].map(([id, names]) => [id, sorted(names)] as [string, [string, string][]])),
  };
}
