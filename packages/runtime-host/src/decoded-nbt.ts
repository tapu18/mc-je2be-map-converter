import { world } from "@minecraft/server";
import { deserializeStorage, type NbtCompound } from "@je2be/core/host";
import { probeHooks } from "./probe-hooks.ts";

const caches: DecodedNbt[] = [];

/**
 * The last decoded NBT of each entity, kept while the text it came from is the same (#1508). The text is read from the
 * entity every time, so a write needs no notice. Callers must not change a returned value.
 */
export class DecodedNbt {
  readonly #kept = new Map<string, {encoded: string; value: NbtCompound}>();
  constructor() { caches.push(this); }
  read(id: string, encoded: string): NbtCompound {
    const known = this.#kept.get(id);
    if (known?.encoded === encoded) {
      probeHooks.reuse?.hit("decoded nbt", id, known.value, () => deserializeStorage(encoded));
      return known.value;
    }
    const value = deserializeStorage(encoded);
    this.keep(id, encoded, value);
    return value;
  }
  /** `value` is what `encoded` decodes to, and the caller no longer changes it. */
  keep(id: string, encoded: string, value: NbtCompound): void { this.#kept.set(id, {encoded, value}); }
  forget(id: string): void { this.#kept.delete(id); }
}

/** Drop the values of entities that were removed or unloaded. */
export function trackDecodedNbt(): void {
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { for (const cache of caches) cache.forget(removedEntityId); });
}
