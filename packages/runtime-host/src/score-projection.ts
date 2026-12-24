import type { RuntimeState, ScoreChanges } from "@je2be/core/host";
import { world, type Player } from "@minecraft/server";
import { FakePlayers, labeledObjective, onlinePlayers, projectDisplaySlots, projectHolder } from "./holders.ts";
import { attempt, type HostError } from "./host-result.ts";

// コアのスコアを BE のスコアボードへ射影する（#634 で host.ts から分割）。

/** The scores to project, as they are when the changes were taken. */
export type Scores = Pick<RuntimeState["scores"], "objectives" | "displayNames" | "displaySlots">;
/** A copy for a projection that runs after further changes. */
export const snapshot = ({objectives, displayNames, displaySlots}: Scores): Scores => ({
  objectives: new Map([...objectives].map(([id, scores]) => [id, new Map(scores)])),
  displayNames: new Map(displayNames), displaySlots: new Map(displaySlots),
});
const ordered = (values: Iterable<string>): string[] => [...values].sort();
export type Projection = { ok: true } | { ok: false; target: string; error: HostError };

/** Bring BE, which holds the scores from before `changes`, to `after`. Only the changed keys are read (#1365). */
export function project(changes: ScoreChanges, after: Scores, deferred: Set<string>): Projection {
  const perform = (target: string, action: () => void): Projection => {
    const result = attempt(action);
    return result.ok ? { ok: true } : { ok: false, target, error: result.error };
  };
  let players: Map<string, Player> | undefined;
  for (const id of ordered(changes.labels.keys())) if (changes.labels.get(id) !== undefined && !after.objectives.has(id)) {
    const result = perform(id, () => { if (!world.scoreboard.removeObjective(id)) throw Error("objective missing"); });
    if (!result.ok) return result;
    for (const key of deferred) if (key.startsWith(id + "\0")) deferred.delete(key);
  }
  for (const id of ordered(new Set([...changes.labels.keys(), ...changes.scores.keys()]))) {
    const scores = after.objectives.get(id);
    if (!scores) continue;
    const label = after.displayNames.get(id) ?? id;
    const recreate = changes.labels.has(id) && changes.labels.get(id) !== label;
    if (recreate) {
      const result = perform(id, () => {
        // A new core objective must not adopt an unmanaged native objective with the same ID.
        if (changes.labels.get(id) === undefined && world.scoreboard.getObjective(id)) throw Error("objective already exists");
        labeledObjective(id, label);
      });
      if (!result.ok) return result;
    }
    const changed = new Set(recreate ? scores.keys() : []);
    for (const [holder, previous] of changes.scores.get(id) ?? []) if (previous !== scores.get(holder)) changed.add(holder);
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
  if (!changes.slots.size) return { ok: true };
  const previous = new Map(after.displaySlots);
  for (const [slot, id] of changes.slots) if (id === undefined) previous.delete(slot); else previous.set(slot, id);
  return perform("display slots", () => projectDisplaySlots(after.displaySlots, previous));
}
