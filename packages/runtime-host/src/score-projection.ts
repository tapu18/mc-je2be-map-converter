import type { RuntimeState } from "@je2be/core/host";
import { world, type Player } from "@minecraft/server";
import { FakePlayers, labeledObjective, onlinePlayers, projectDisplaySlots, projectHolder } from "./holders.ts";
import { attempt, type HostError } from "./host-result.ts";

// コアのスコアを BE のスコアボードへ射影する（#634 で host.ts から分割）。

export type Scores = Map<string, Map<string, number>> & {displayNames: Map<string, string>; displaySlots: Map<string, string>};
export const snapshot = (state: RuntimeState): Scores => Object.assign(new Map([...state.scores.objectives].map(([id, scores]) => [id, new Map(scores)])), {
  displayNames: new Map(state.scores.displayNames), displaySlots: new Map(state.scores.displaySlots),
});
const ordered = (values: Iterable<string>): string[] => [...values].sort();
export type Projection = { ok: true } | { ok: false; target: string; error: HostError };

export function project(before: Scores, after: Scores, deferred: Set<string>): Projection {
  const perform = (target: string, action: () => void): Projection => {
    const result = attempt(action);
    return result.ok ? { ok: true } : { ok: false, target, error: result.error };
  };
  let players: Map<string, Player> | undefined;
  for (const id of ordered(before.keys())) if (!after.has(id)) {
    const result = perform(id, () => { if (!world.scoreboard.removeObjective(id)) throw Error("objective missing"); });
    if (!result.ok) return result;
    for (const key of deferred) if (key.startsWith(id + "\0")) deferred.delete(key);
  }
  for (const id of ordered(after.keys())) {
    const scores = after.get(id)!;
    const label = after.displayNames.get(id) ?? id;
    const recreate = !before.has(id) || before.displayNames.get(id) !== label;
    if (recreate) {
      const result = perform(id, () => {
        // A new core objective must not adopt an unmanaged native objective with the same ID.
        if (!before.has(id) && world.scoreboard.getObjective(id)) throw Error("objective already exists");
        labeledObjective(id, label);
      });
      if (!result.ok) return result;
    }
    const previous = before.get(id) ?? new Map<string, number>();
    const changed = [...previous.keys()].filter(holder => !scores.has(holder));
    for (const holder of scores.keys()) if (recreate || previous.get(holder) !== scores.get(holder)) changed.push(holder);
    let fakes: FakePlayers | undefined;
    for (const holder of ordered(changed)) {
      const result = perform(`${id}/${holder}`, () => {
        const objective = world.scoreboard.getObjective(id);
        if (!objective) throw Error("objective missing");
        players ??= onlinePlayers();
        fakes ??= new FakePlayers(objective);
        if (projectHolder(objective, holder, scores.get(holder), players, fakes)) deferred.delete(`${id}\0${holder}`);
        else deferred.add(`${id}\0${holder}`);
      });
      if (!result.ok) return result;
    }
  }
  return perform("display slots", () => projectDisplaySlots(after.displaySlots, before.displaySlots));
}
