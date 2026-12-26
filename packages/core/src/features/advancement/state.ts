import { isEarlierJavaRelease } from "../../command/java-release.ts";
import type { MappingLookup } from "../../mappings/mappings.ts";
import { readAdvancementTrigger, type AdvancementTrigger, type Trigger } from "./triggers.ts";

export interface AdvancementDefinition {
  criteria: string[];
  requirements: string[][];
  parent?: string;
  reward?: string;
  triggers?: Record<string, AdvancementTrigger>;
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resource(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(value)) return;
  return value.includes(":") ? value : "minecraft:" + value;
}

/** Keep the parts of a Java definition used by manual commands and selectors. */
export function readAdvancementDefinition(raw: unknown, mappings?: MappingLookup, sourceVersion?: string): AdvancementDefinition | undefined {
  if (!object(raw) || !object(raw.criteria)) return;
  const criteria = Object.keys(raw.criteria);
  if (!criteria.length || Object.values(raw.criteria).some(value => !object(value) || !resource(value.trigger))) return;
  const parent = resource(raw.parent);
  if (raw.parent !== undefined && parent === undefined) return;
  if (raw.rewards !== undefined && !object(raw.rewards)) return;
  const reward = resource(raw.rewards?.function);
  if (raw.rewards?.function !== undefined && reward === undefined) return;

  const names = new Set(criteria);
  const used = new Set<string>();
  const requirements: string[][] = [];
  // Java before 1.20.3 takes an empty list for a missing one, and later versions reject it (measured on 1.20 to 1.20.3, #1682).
  const omitted = Array.isArray(raw.requirements) && !raw.requirements.length && isEarlierJavaRelease(sourceVersion ?? "26.3", "1.20.3");
  if (raw.requirements === undefined || omitted) {
    requirements.push(...criteria.map(name => [name]));
  } else {
    if (!Array.isArray(raw.requirements)) return;
    for (const group of raw.requirements) {
      if (!Array.isArray(group) || !group.length) return;
      const alternatives: string[] = [];
      for (const name of group) {
        if (typeof name !== "string" || !names.has(name)) return;
        used.add(name);
        alternatives.push(name);
      }
      requirements.push(alternatives);
    }
    if (used.size !== names.size) return;
  }
  const triggers: Record<string, AdvancementTrigger> = {};
  for (const [name, value] of Object.entries(raw.criteria)) {
    const trigger = readAdvancementTrigger(value, mappings, sourceVersion);
    if (trigger) triggers[name] = trigger;
  }
  return {criteria, requirements, ...(parent !== undefined && {parent}), ...(reward !== undefined && {reward}),
    ...(Object.keys(triggers).length && {triggers})};
}

export type AdvancementMode = "only" | "from" | "until" | "through" | "everything";
type Progress = Map<string, Set<string>>;

function complete(definition: AdvancementDefinition, achieved?: ReadonlySet<string>): boolean {
  return achieved !== undefined && definition.requirements.every(group => group.some(name => achieved.has(name)));
}

export class AdvancementState {
  readonly definitions = new Map<string, AdvancementDefinition>();
  // Writes go through change and restorePlayer so that the per-player change marks stay complete (#877).
  readonly #progress = new Map<string, Progress>();
  get progress(): ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> { return this.#progress; }
  /** Players whose progress changed since the last takeChanged. Not part of the state's value. */
  #changed = new Set<string>();
  /** Return the players changed since the previous call and start a new set (#877). */
  takeChanged(): ReadonlySet<string> { const changed = this.#changed; this.#changed = new Set(); return changed; }
  /** The triggers that some definition listens to. */
  readonly triggers = new Set<Trigger>();
  private readonly children = new Map<string, string[]>();

  setDefinitions(definitions: ReadonlyMap<string, AdvancementDefinition>): void {
    this.definitions.clear();
    this.children.clear();
    this.triggers.clear();
    for (const [id, definition] of definitions) {
      this.definitions.set(id, definition);
      for (const trigger of Object.values(definition.triggers ?? {})) if ("trigger" in trigger) this.triggers.add(trigger.trigger);
      const parent = definition.parent;
      if (parent === undefined) continue;
      const siblings = this.children.get(parent) ?? [];
      siblings.push(id);
      this.children.set(parent, siblings);
    }
  }

  select(mode: AdvancementMode, id: string): string[] {
    if (mode === "everything") return [...this.definitions.keys()];
    if (!this.definitions.has(id)) return [];
    const result: string[] = [];
    const seen = new Set([id]);
    if (mode === "until" || mode === "through") {
      let parent = this.definitions.get(id)?.parent;
      while (parent !== undefined && this.definitions.has(parent) && !seen.has(parent)) {
        seen.add(parent);
        result.push(parent);
        parent = this.definitions.get(parent)?.parent;
      }
    }
    result.push(id);
    if (mode === "from" || mode === "through") {
      const pending = [...(this.children.get(id) ?? [])].reverse();
      while (pending.length) {
        const child = pending.pop()!;
        if (seen.has(child)) continue;
        seen.add(child);
        result.push(child);
        const children = this.children.get(child) ?? [];
        for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
      }
    }
    return result;
  }

  matches(player: string, tests: Record<string, boolean | Record<string, boolean>>): boolean {
    const progress = this.progress.get(player);
    return Object.entries(tests).every(([id, test]) => {
      const definition = this.definitions.get(id);
      if (!definition) return false;
      const achieved = progress?.get(id);
      if (typeof test === "boolean") return complete(definition, achieved) === test;
      return Object.entries(test).every(([criterion, expected]) =>
        definition.criteria.includes(criterion) && (achieved?.has(criterion) ?? false) === expected);
    });
  }

  change(player: string, id: string, grant: boolean, criterion?: string): {changed: boolean; completed: boolean} {
    const definition = this.definitions.get(id)!;
    const playerProgress: Progress = this.#progress.get(player) ?? new Map();
    const achieved = playerProgress.get(id) ?? new Set<string>();
    const wasComplete = complete(definition, achieved);
    // Java skips an already complete advancement for a bulk grant, even with unearned alternatives.
    if (criterion === undefined && grant && wasComplete) return {changed: false, completed: false};
    let changed = false;
    for (const name of criterion === undefined ? definition.criteria : [criterion]) {
      if (grant) {
        if (!achieved.has(name)) { achieved.add(name); changed = true; }
      } else if (achieved.delete(name)) changed = true;
    }
    if (changed) this.#changed.add(player);
    if (achieved.size) {
      playerProgress.set(id, achieved);
      this.#progress.set(player, playerProgress);
    } else {
      playerProgress.delete(id);
      if (!playerProgress.size) this.#progress.delete(player);
    }
    return {changed, completed: grant && !wasComplete && complete(definition, achieved)};
  }

  restorePlayer(player: string, raw: unknown): void {
    if (!Array.isArray(raw)) throw Error("invalid advancement progress");
    const progress: Progress = new Map();
    for (const pair of raw) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || !Array.isArray(pair[1])
        || !pair[1].length || pair[1].some(name => typeof name !== "string") || progress.has(pair[0])) {
        throw Error("invalid advancement progress");
      }
      const criteria = new Set<string>(pair[1]);
      if (criteria.size !== pair[1].length) throw Error("invalid advancement progress");
      progress.set(pair[0], criteria);
    }
    if (!progress.size) return;
    this.#progress.set(player, progress);
    this.#changed.add(player);
  }
}
