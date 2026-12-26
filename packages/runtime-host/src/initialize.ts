import { system, world } from "@minecraft/server";
import { deserializeStorage, RESTORE_AREA_SIDE, RuntimeState } from "@je2be/core/host";
import { restoreOrInitialize } from "./persistence.ts";
import { restoreEntities } from "./restore.ts";
import { projectAllScores } from "./holders.ts";
import { chunkCount } from "./restore-batches.ts";
import { loadTickingArea } from "./ticking-area.ts";
import type { ObjectiveData, PlacedEntity, SavedForceloadArea } from "@je2be/core/host";

export const INIT_PROPERTY = "je2be:initialized";
export const INIT_LOG_MARK = "[je2be] initialized";

export async function initialize(objectives: ObjectiveData, entities: PlacedEntity[], storage: {id: string; chunks: string[]}[] = [], savedForceload: SavedForceloadArea[] = []): Promise<RuntimeState> {
  const state = restoreOrInitialize({get: key => world.getDynamicProperty(key), set: (key, value) => world.setDynamicProperty(key, value)}, () => {
    const initial = new RuntimeState();
    for (const [id, scores, criterion, enabled, display] of objectives) {
      initial.scores.addObjective(id, criterion ?? undefined, display?.displayName);
      for (const slot of display?.slots ?? []) initial.scores.setDisplaySlot(slot, id);
      for (const [holder, name] of display?.playerNames ?? []) initial.scores.setPlayerName(holder, id, name);
      for (const holder of enabled ?? []) initial.scores.setTriggerEnabled(holder, id, true);
      for (const [holder, score] of scores) if (!initial.scores.set(holder, id, score)) throw Error(`invalid initial score ${id}/${holder}`);
    }
    for (const entry of storage) initial.storage.values.set(entry.id, deserializeStorage(entry.chunks.join("")));
    return initial;
  });
  projectAllScores(state);
  if (world.getDynamicProperty(INIT_PROPERTY)) {
    if (savedForceload.length) await restoreSavedForceload(savedForceload);
    return state;
  }
  const count = objectives.reduce((total, [, scores]) => total + scores.length, 0);
  // Before the entities: releasing their temporary area and loading the same chunks again right after it sometimes
  // left the entities of a chunk out until the next world load (#1604).
  await restoreSavedForceload(savedForceload, RESTORE_AREA_SIDE ** 2);
  const {failures, pending, missing, loaded, elapsedMs} = await restoreEntities(entities);
  if (pending === 0) {
    world.setDynamicProperty(INIT_PROPERTY, true);
    if (savedForceload.some((_, index) => !world.tickingAreaManager.hasTickingArea(forceloadId(index)))) {
      // Let BDS release the temporary entity area before allocating the areas that left it no room.
      await system.waitTicks(1);
      await restoreSavedForceload(savedForceload);
    }
  }
  console.warn(`${INIT_LOG_MARK} ${count} named scores, ${entities.length} entity placements, ${failures} entity errors, ` +
    `${loaded} ticking areas in ${elapsedMs} ms, ${pending} batches deferred until next world load`);
  // One unloadable area must not keep the whole world from starting (#653), so the caller goes on to load and tick.
  if (pending) console.warn(`[je2be] starting without ${missing} of ${entities.length} entities: ${pending} areas did not load; ` +
    "reopen the world to place them");
  return state;
}

const forceloadId = (index: number) => `je2be_saved_forceload_${index}`;

/** Skips the areas that would leave fewer than `reserve` chunks for the restore of entities. */
async function restoreSavedForceload(areas: SavedForceloadArea[], reserve = 0): Promise<void> {
  // Script API areas are scoped to this pack and disappear when the world closes.
  for (const [index, area] of areas.entries()) {
    const id = forceloadId(index);
    try {
      const manager = world.tickingAreaManager;
      if (manager.hasTickingArea(id)) continue;
      if (reserve && manager.chunkCount + chunkCount(area) + reserve > manager.maxChunkCount) continue;
      const dimension = world.getDimension(area.dimension);
      const from = {x: area.min.x * 16, y: 0, z: area.min.z * 16};
      const to = {x: area.max.x * 16, y: 0, z: area.max.z * 16};
      await loadTickingArea(id, {dimension, from, to});
    } catch (error) {
      console.warn(`[je2be] saved forceload area deferred until next world load ${JSON.stringify(area)}: ${error}`);
    }
  }
}
