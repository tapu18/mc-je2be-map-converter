import { applyEntityInitialState, applyEquipment, initialSpawnOptions } from "./entity-initial-state.ts";
import { attachFrame } from "./frames.ts";
import { placeDisplay } from "./display.ts";
import { placeInteraction } from "./interaction.ts";
import { randomUuid } from "./java-uuid.ts";
import { placeMarker } from "./marker.ts";
import { deserializeStorage, isDisplayType, mannequinType, nbt, startsAsBaby } from "@je2be/core/host";
import { world, system, TickingAreaError, TickingAreaErrorReason, type Dimension, type Entity } from "@minecraft/server";
import type { PlacedEntity } from "@je2be/core/host";
import { applyArmorStandInvisibility, applyTransform, holdStandPitch, javaUuidProperty, setEntityName } from "./entity-nbt.ts";
import { removeRiders, spawnAged } from "./mob-age.ts";
import { withoutLlamas } from "./trader-llamas.ts";
import { mountDisplay } from "./passengers.ts";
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
  let missing = 0;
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
        const findRestored = restoredIn(dimension);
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
          placeEntity(entry, dimension, findRestored, attempt);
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
      missing += end - index;
      console.warn("[je2be] entity restore batch deferred " + JSON.stringify({
        dimension: batch.dimension, min, max, start: index, end, error: String(error)
      }));
    } finally {
      waitBeforeArea = releaseArea() || waitBeforeArea;
    }
  }
  return {failures, pending, missing, loaded, elapsedMs: Date.now() - started};
}

/**
 * Find an ordinary entity that an interrupted restore already placed (#857): the world may have saved it without the
 * progress. Unlike displays and markers it may have moved since, so each type is searched once in the loaded area
 * instead of at the saved position.
 */
function restoredIn(dimension: Dimension) {
  const types = new Map<string, Map<unknown, Entity>>();
  return (type: string, uuid: string): Entity | undefined => {
    let found = types.get(type);
    if (!found) types.set(type, found = new Map(dimension.getEntities({type}).map(entity => [entity.getDynamicProperty(javaUuidProperty), entity])));
    return found.get(uuid);
  };
}

/**
 * Place one saved entity. Shared with the templates of LOAD blocks, whose entities have no UUID of their own (#1067).
 * `placed` receives a display.
 */
export function placeEntity(entry: PlacedEntity, dimension: Dimension, findRestored: ReturnType<typeof restoredIn>, attempt: (field: string, run: () => void) => void, placed?: (entity: Entity) => void): void {
  attempt("spawn", () => {
    if (entry.displayNbt !== undefined) {
      // Resume after an interrupted restore: only this chunk is searched, keeping the batch linear (#640).
      let entity = entry.uuid ? dimension.getEntities({type: entry.type, location: entry.pos, maxDistance: 1})
        .find(entity => entity.getDynamicProperty(javaUuidProperty) === entry.uuid) : undefined;
      if (entity && entity.getDynamicProperty(entry.type + "_ready") !== true) { entity.remove(); entity = undefined; }
      entity ??= placeDisplay(entry.dimension, entry.pos, entry.type, entry.displayNbt, entry.uuid ?? randomUuid(), entry.tags, entry.rot, entry.onGround);
      placed?.(entity);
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
        if (entry.onGround) initial.value.set("OnGround", nbt.byte(1));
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
    const restored = entry.uuid ? findRestored(entry.type, entry.uuid) : undefined;
    if (restored) {
      // An entity is placed within one tick, so a saved one is complete. Scores are saved apart from entities.
      for (const [objective, score] of entry.scores) attempt("score." + objective, () => {
        world.scoreboard.getObjective(objective)!.setScore(restored, score);
      });
      return;
    }
    if (entry.savedFrame) {
      const frame = attachFrame(dimension, entry.pos, entry.type, entry.savedFrame, attempt);
      if (entry.uuid) attempt("UUID", () => frame.setDynamicProperty(javaUuidProperty, entry.uuid));
      if (entry.initialState) applyEntityInitialState(frame, entry.initialState, attempt);
      for (const tag of entry.tags) attempt("Tags", () => {
        if (!frame.addTag(tag) && !frame.hasTag(tag)) throw Error("tag was rejected: " + tag);
      });
      for (const [objective, score] of entry.scores) attempt("score." + objective, () => {
        world.scoreboard.getObjective(objective)!.setScore(frame, score);
      });
      return;
    }
    const state = entry.initialState ?? {persistent: entry.persistent};
    const entity = spawnAged(entry.type, spawnEvent => dimension.spawnEntity(entry.type, entry.pos, { initialRotation: entry.rot.y, ...initialSpawnOptions(state), ...(spawnEvent && {spawnEvent}) }), startsAsBaby(state));
    removeRiders(entity);
    withoutLlamas(entity);
    if (entry.uuid) attempt("UUID", () => entity.setDynamicProperty(javaUuidProperty, entry.uuid));
    attempt("Rotation", () => {
      if (entry.type === mannequinType) applyTransform(entity, {rotation: [entry.rot.y, entry.rot.x]});
      else { entity.setRotation(entry.rot); holdStandPitch(entity, entry.rot.x); }
    });
    if (entry.initialState) applyEntityInitialState(entity, entry.initialState, attempt);
    if (entry.invisible) attempt("Invisible", () => applyArmorStandInvisibility(entity, true));
    if (entry.professionEvent) attempt("VillagerData.profession", () => entity.triggerEvent(entry.professionEvent!));
    const display = entry.name;
    if (display !== undefined) attempt("CustomName", () => setEntityName(entity, display, entry.nameNbt));
    for (const tag of entry.tags) attempt("Tags", () => {
      if (!entity.addTag(tag) && !entity.hasTag(tag)) throw Error("tag was rejected: " + tag);
    });
    applyEquipment(entity, entry.equipment, attempt);
    if (entry.vehicle) attempt("Passengers", () => {
      const vehicle = dimension.getEntities({location: entry.pos, maxDistance: 4}).find(other => isDisplayType(other.typeId) && other.getDynamicProperty(javaUuidProperty) === entry.vehicle);
      if (!vehicle) throw Error("the display that carries the mob is missing");
      mountDisplay(vehicle, entity);
    });
    for (const [objective, score] of entry.scores) attempt("score." + objective, () => {
      world.scoreboard.getObjective(objective)!.setScore(entity, score);
    });
  });
}
