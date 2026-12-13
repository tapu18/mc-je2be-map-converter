import { applyEntityInitialState, applyEquipment, initialSpawnOptions } from "./entity-initial-state.ts";
import { placeDisplay, randomUuid } from "./display.ts";
import { placeInteraction } from "./interaction.ts";
import { placeMarker } from "./marker.ts";
import { deserializeStorage, nbt } from "@je2be/core/host";
import { world, system, TickingAreaError, TickingAreaErrorReason, type Dimension } from "@minecraft/server";
import type { PlacedEntity } from "@je2be/core/host";
import { applyArmorStandInvisibility, holdStandPitch, javaUuidProperty, setEntityName } from "./entity-nbt.ts";
import { loadTickingArea } from "./ticking-area.ts";
import { chunkCount, restoreBatch, restoreBatches } from "./restore-batches.ts";

const PROGRESS = "je2be:entity_progress";
const RETRY = "je2be:entity_retry:";
const AREA = "je2be_entity_init";
const ENTITIES_PER_TICK = 32;

export async function restoreEntities(entities: PlacedEntity[]) {
  let progress = Number(world.getDynamicProperty(PROGRESS) ?? 0);
  let pending = 0;
  let failures = 0;
  let loaded = 0;
  const started = Date.now();
  const areas = world.tickingAreaManager;
  const releaseArea = () => {
    try {
      if (!areas.hasTickingArea(AREA)) return false;
      areas.removeTickingArea(AREA);
      return true;
    } catch (error) {
      console.warn(`[je2be] could not remove entity restore ticking area ${AREA}: ${error}`);
      return false;
    }
  };
  let waitBeforeArea = releaseArea();
  const advance = (index: number) => {
    if (index <= progress) return;
    world.setDynamicProperty(PROGRESS, index);
    progress = index;
  };
  for (const batch of restoreBatches(entities)) {
    const {start, end, min, max} = batch;
    const key = RETRY + start;
    const retry = world.getDynamicProperty(key) as number | undefined;
    let index = retry ?? Math.max(progress, start);
    if (index >= end) {
      if (retry !== undefined) {
        advance(end);
        world.setDynamicProperty(key, undefined);
      }
      continue;
    }
    // Temporarily load the rectangle without relying on a player or the spawn chunks.
    try {
      const dimension = world.getDimension(batch.dimension);
      let maxChunks: number | undefined;
      while (index < end) {
        // Normally the rest of the batch; smaller once the batch turned out not to fit in the chunk limit (#853).
        const part = restoreBatch(entities, index, end, maxChunks);
        // Let BDS release the previous area before reusing its identifier.
        if (waitBeforeArea) await system.waitTicks(1);
        waitBeforeArea = false;
        const from = {x: part.min.x * 16, y: 0, z: part.min.z * 16};
        const to = {x: part.max.x * 16, y: 0, z: part.max.z * 16};
        try {
          await loadTickingArea(AREA, {dimension, from, to});
        } catch (error) {
          const chunks = chunkCount(part);
          if (chunks === 1 || !(error instanceof TickingAreaError) || error.reason !== TickingAreaErrorReason.OverChunkLimit) throw error;
          const free = areas.maxChunkCount - areas.chunkCount;
          maxChunks = free < chunks ? Math.max(1, free) : chunks >> 1;
          continue;
        }
        loaded++;
        while (index < part.end) {
          const entry = entities[index]!;
          const attempt = (field: string, run: () => void) => {
            try { run(); } catch (error) {
              failures++;
              console.warn("[je2be] entity " + JSON.stringify({
                type: entry.type, uuid: entry.uuid, dimension: entry.dimension, pos: entry.pos, field, error: String(error)
              }));
            }
          };
          placeEntity(entry, dimension, attempt);
          index++;
          if (retry !== undefined) world.setDynamicProperty(key, index);
          advance(index);
          if (index % ENTITIES_PER_TICK === 0) await system.waitTicks(1);
        }
        waitBeforeArea = releaseArea();
      }
      world.setDynamicProperty(key, undefined);
    } catch (error) {
      // Store the unfinished suffix before advancing the main cursor past it.
      // Earlier failed rectangles can be retried without replaying later placements.
      world.setDynamicProperty(key, index);
      advance(end);
      pending++;
      console.warn("[je2be] entity restore batch deferred " + JSON.stringify({
        dimension: batch.dimension, min, max, start: index, end, error: String(error)
      }));
    } finally {
      waitBeforeArea = releaseArea() || waitBeforeArea;
    }
  }
  return {failures, pending, loaded, elapsedMs: Date.now() - started};
}

function placeEntity(entry: PlacedEntity, dimension: Dimension, attempt: (field: string, run: () => void) => void): void {
  attempt("spawn", () => {
    if (entry.displayNbt !== undefined) {
      // Resume after an interrupted restore: only this chunk is searched, keeping the batch linear (#640).
      let entity = entry.uuid ? dimension.getEntities({type: entry.type, location: entry.pos, maxDistance: 1})
        .find(entity => entity.getDynamicProperty(javaUuidProperty) === entry.uuid) : undefined;
      if (entity && entity.getDynamicProperty(entry.type + "_ready") !== true) { entity.remove(); entity = undefined; }
      entity ??= placeDisplay(entry.dimension, entry.pos, entry.type, entry.displayNbt, entry.uuid ?? randomUuid(), entry.tags, entry.rot);
      for (const [objective, score] of entry.scores) attempt("score." + objective, () => {
        world.scoreboard.getObjective(objective)!.setScore(entity, score);
      });
      return;
    }
    if (["je2be:marker", "je2be:interaction"].includes(entry.type)) {
      // As for displays above, only the saved position is searched (#836).
      let entity = entry.uuid ? dimension.getEntities({type: entry.type, location: entry.pos, maxDistance: 1})
        .find(entity => entity.getDynamicProperty(javaUuidProperty) === entry.uuid) : undefined;
      if (entity && entity.getDynamicProperty(entry.type + "_ready") !== true) { entity.remove(); entity = undefined; }
      if (!entity) {
        const encoded = entry.type === "je2be:interaction" ? entry.interactionNbt : entry.markerNbt;
        const initial = encoded ? deserializeStorage(encoded) : nbt.compound({});
        initial.value.set("Tags", nbt.list("string", entry.tags.map(nbt.string)));
        initial.value.set("Rotation", nbt.list("float", [nbt.float(entry.rot.y), nbt.float(entry.rot.x)]));
        entity = (entry.type === "je2be:interaction" ? placeInteraction : placeMarker)(entry.dimension, entry.pos, initial, entry.uuid ?? randomUuid());
      }
      if (entry.initialState) applyEntityInitialState(entity, entry.initialState, attempt);
      const name = entry.name;
      if (!entry.initialState && name !== undefined) attempt("CustomName", () => setEntityName(entity, name, entry.nameNbt));
      for (const [objective, score] of entry.scores) attempt("score." + objective, () => {
        world.scoreboard.getObjective(objective)!.setScore(entity, score);
      });
      return;
    }
    const entity = dimension.spawnEntity(entry.type, entry.pos, { initialRotation: entry.rot.y, ...initialSpawnOptions(entry.initialState ?? {persistent: entry.persistent}) });
    if (entry.uuid) attempt("UUID", () => entity.setDynamicProperty(javaUuidProperty, entry.uuid));
    attempt("Rotation", () => { entity.setRotation(entry.rot); holdStandPitch(entity, entry.rot.x); });
    if (entry.initialState) applyEntityInitialState(entity, entry.initialState, attempt);
    if (entry.invisible) attempt("Invisible", () => applyArmorStandInvisibility(entity, true));
    if (entry.professionEvent) attempt("VillagerData.profession", () => entity.triggerEvent(entry.professionEvent!));
    const display = entry.name;
    if (display !== undefined) attempt("CustomName", () => setEntityName(entity, display, entry.nameNbt));
    for (const tag of entry.tags) attempt("Tags", () => {
      if (!entity.addTag(tag) && !entity.hasTag(tag)) throw Error("tag was rejected: " + tag);
    });
    applyEquipment(entity, entry.equipment, attempt);
    for (const [objective, score] of entry.scores) attempt("score." + objective, () => {
      world.scoreboard.getObjective(objective)!.setScore(entity, score);
    });
  });
}
