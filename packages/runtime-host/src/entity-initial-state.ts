import type { Entity, SpawnEntityOptions } from "@minecraft/server";
import type { EntityInitialState } from "../../core/src/features/entity/initial-state.ts";
import { applyArmorStandGravity, applyArmorStandInvisibility, setEntityName } from "./entity-nbt.ts";

export function initialSpawnOptions(state: EntityInitialState): SpawnEntityOptions {
  return state.persistent === undefined ? {} : {initialPersistence: state.persistent};
}

/** Apply each independent field and let placement report individual failures. */
export function applyEntityInitialState(entity: Entity, state: EntityInitialState, attempt: (field: string, run: () => void) => void = (_field, run) => run()): void {
  if (state.name) attempt("CustomName", () => setEntityName(entity, state.name!.display, state.name!.stored));
  if (state.invisible !== undefined) attempt("Invisible", () => applyArmorStandInvisibility(entity, state.invisible!));
  if (state.noGravity !== undefined) attempt("NoGravity", () => applyArmorStandGravity(entity, state.noGravity!));
  if (state.health !== undefined) attempt("Health", () => {
    const health = entity.getComponent("minecraft:health");
    if (!health || !health.setCurrentValue(Math.max(health.effectiveMin, Math.min(health.effectiveMax, state.health!)))) throw Error("Health: Bedrock health component rejected the initial value");
  });
}
