import type { Predicate } from "./predicates.ts";
import type { AdvancementDefinition } from "../features/advancement/state.ts";
import { deserializeCommandIR } from "../command/ir-codec.ts";
import type { RuntimeState } from "./command.ts";

type Pack = { functions: Record<string, string[]>; tags: Record<string, unknown>; advancements?: Record<string, AdvancementDefinition>; predicates?: Record<string, Predicate> };
export type Datapacks = { schemaVersion: 1; packs: Pack[] };

/** Load ordered pack overrides and resolve function tags before any function runs. Tags Java would not load are skipped and returned. */
export function loadDatapacks(state: RuntimeState, data: Datapacks): { skippedTags: SkippedFunctionTag[] } {
  if (data.schemaVersion !== 1) throw Error("unsupported datapack schema");
  state.predicates.definitions.clear();
  const tags = new Map<string, FunctionTagEntry[]>();
  const advancements = new Map<string, AdvancementDefinition>();
  for (const pack of data.packs) {
    for (const [id, predicate] of Object.entries(pack.predicates ?? {})) state.predicates.definitions.set(id, predicate);
    for (const [id, definition] of Object.entries(pack.advancements ?? {})) advancements.set(id, definition);
    for (const [id, lines] of Object.entries(pack.functions)) {
      state.functions.set(id, lines.map(line => {
        const decoded = deserializeCommandIR(line);
        if (!decoded.ok) throw Error(`function ${id}: ${decoded.diagnostic}`);
        return decoded.document.ir;
      }));
    }
    mergeFunctionTags(tags, pack.tags);
  }
  state.advancements.setDefinitions(advancements);
  const resolved = resolveFunctionTags(tags, id => state.functions.has(id));
  for (const [id, values] of resolved.tags) state.functionTags.set(id, values);
  return {skippedTags: resolved.skipped};
}

export type FunctionTagEntry = { id: string; required: boolean };

/** Read one value of a function tag file. */
export function readFunctionTagEntry(value: unknown): FunctionTagEntry | undefined {
  if (typeof value === "string") return { id: value, required: true };
  if (value && typeof value === "object" && "id" in value && typeof value.id === "string" && (!("required" in value) || typeof value.required === "boolean")) {
    return { id: value.id, required: !("required" in value) || value.required as boolean };
  }
  return undefined;
}

/** Merge one pack's tag files over the tags of the packs below it, honouring `replace`. */
export function mergeFunctionTags(tags: Map<string, FunctionTagEntry[]>, packTags: Record<string, unknown>): void {
  for (const [id, raw] of Object.entries(packTags)) {
    if (!raw || typeof raw !== "object" || !("values" in raw) || !Array.isArray(raw.values)) throw Error(`invalid tag ${id}`);
    const tag = raw as { replace?: unknown; values: unknown[] };
    if (tag.replace !== undefined && typeof tag.replace !== "boolean") throw Error(`invalid tag ${id}`);
    const values = tag.replace ? [] : [...(tags.get(id) ?? [])];
    for (const value of tag.values) {
      const entry = readFunctionTagEntry(value);
      if (!entry) throw Error(`invalid tag entry ${id}`);
      values.push(entry);
    }
    tags.set(id, values);
  }
}

/** A tag Java does not load because a required entry names a function or tag that is not loaded. */
export type SkippedFunctionTag = { id: string; missing: string[] };

/**
 * Resolve merged tag entries the way Java's tag loader does (#630, measured on Java 26.3 and 1.20.4):
 * a tag with a missing required function or tag is not loaded at all, and tags naming it are not loaded either.
 * Other tags still load. Cycles are rejected.
 */
export function resolveFunctionTags(tags: ReadonlyMap<string, readonly FunctionTagEntry[]>, hasFunction: (id: string) => boolean) {
  const resolved = new Map<string, string[] | undefined>();
  const skipped: SkippedFunctionTag[] = [];
  const resolve = (id: string, stack: string[]): string[] | undefined => {
    if (resolved.has(id)) return resolved.get(id);
    if (stack.includes(id)) throw Error(`cyclic function tag ${id}`);
    const entries = tags.get(id);
    if (!entries) return undefined;
    const result: string[] = [];
    const missing: string[] = [];
    for (const entry of entries) {
      if (entry.id.startsWith("#")) {
        const nested = resolve(entry.id.slice(1), [...stack, id]);
        if (nested) result.push(...nested);
        else if (entry.required) missing.push(entry.id);
      } else if (hasFunction(entry.id)) result.push(entry.id);
      else if (entry.required) missing.push(entry.id);
    }
    const value = missing.length ? undefined : [...new Set(result)];
    if (missing.length) skipped.push({id, missing});
    resolved.set(id, value);
    return value;
  };
  for (const id of tags.keys()) resolve(id, []);
  return {
    tags: new Map([...resolved].filter((entry): entry is [string, string[]] => entry[1] !== undefined)),
    skipped: skipped.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  };
}
