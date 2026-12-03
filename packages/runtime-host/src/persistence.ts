import { deserializeStorage, serializeStorage } from "../../core/src/command/ir-codec.ts";
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { eventCriterion } from "../../core/src/runtime/scores.ts";
import type { ExecutionHost } from "../../core/src/runtime/context.ts";

/** Minimal synchronous dynamic-property interface, also usable by a Node fake. */
export interface Properties {
  get(key: string): unknown;
  set(key: string, value?: string): void;
}
type Entry = { kind: "score" | "storage" | "schedule" | "advancement"; id: string; generation: number; chunks: number; slot: number; criterion?: string; enabled?: string[] };
type Index = { version: 1; generation: number; entries: Entry[] };
type Marker = { version: 2; generation: number; chunks: number };
const indexKey = (generation: number, chunk: number) => `je2be:state:index:${generation}:${chunk}`;
const marker = "je2be:state:commit";
const scheduleId = "queue";
const key = (generation: number, slot: number, chunk: number) => `je2be:state:${generation}:${slot}:${chunk}`;

/** Splits without separating surrogate pairs and without relying on Node or DOM APIs. */
export function splitUtf8(text: string): string[] {
  const chunks: string[] = []; let part = "", size = 0;
  for (const c of text) {
    const n = c.codePointAt(0)!;
    const bytes = n < 0x80 ? 1 : n < 0x800 ? 2 : n < 0x10000 ? 3 : 4;
    if (size + bytes > 32767) { chunks.push(part); part = ""; size = 0; }
    part += c; size += bytes;
  }
  chunks.push(part); return chunks;
}
function readIndex(properties: Properties): {index: Index; chunks: number} | undefined {
  const raw = properties.get(marker);
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw Error("invalid state commit marker");
  const committed = JSON.parse(raw) as Index | Marker;
  let index: Index;
  if (committed.version === 2) {
    if (!Number.isSafeInteger(committed.generation) || committed.generation < 1 || !Number.isSafeInteger(committed.chunks) || committed.chunks < 1) throw Error("invalid state commit marker");
    let encoded = "";
    for (let i = 0; i < committed.chunks; i++) {
      const part = properties.get(indexKey(committed.generation, i));
      if (typeof part !== "string") throw Error(`missing state index chunk ${committed.generation}/${i}`);
      encoded += part;
    }
    index = JSON.parse(encoded) as Index;
    if (index.generation !== committed.generation) throw Error("state index generation mismatch");
  } else index = committed;
  if (index.version !== 1 || !Number.isSafeInteger(index.generation) || index.generation < 1 || !Array.isArray(index.entries)) throw Error("invalid state index");
  const seen = new Set<string>();
  for (const e of index.entries) {
    const validCriterion = e.criterion === undefined ||
      (e.kind === "score" && typeof e.criterion === "string" && (e.criterion === "trigger" || eventCriterion(e.criterion) === e.criterion));
    if ((e.kind !== "score" && e.kind !== "storage" && e.kind !== "advancement" && !(e.kind === "schedule" && e.id === scheduleId)) || typeof e.id !== "string" || !Number.isSafeInteger(e.generation) || e.generation < 1 || e.generation > index.generation || !Number.isSafeInteger(e.slot) || e.slot < 0 || !Number.isSafeInteger(e.chunks) || e.chunks < 1 || !validCriterion || (e.enabled !== undefined && (e.criterion !== "trigger" || !Array.isArray(e.enabled) || !e.enabled.every(x => typeof x === "string"))) || seen.has(`${e.kind}:${e.id}`)) throw Error("invalid state index entry");
    seen.add(`${e.kind}:${e.id}`);
  }
  return {index, chunks: committed.version === 2 ? committed.chunks : 0};
}
function payload(properties: Properties, e: Entry): string {
  let result = "";
  for (let i = 0; i < e.chunks; i++) {
    const chunk = properties.get(key(e.generation, e.slot, i));
    if (typeof chunk !== "string") throw Error(`missing state chunk ${e.generation}/${e.slot}/${i}`);
    result += chunk;
  }
  return result;
}
function units(state: RuntimeState): Map<string, {kind: Entry["kind"]; id: string; data: string}> {
  const result = new Map<string, {kind: Entry["kind"]; id: string; data: string}>();
  for (const [id, scores] of state.scores.objectives) result.set(`score:${id}`, {kind: "score", id, data: JSON.stringify({scores: [...scores].sort(([a], [b]) => a.localeCompare(b)), displayName: state.scores.displayNames.get(id) ?? id,
    slots: [...state.scores.displaySlots].filter(([, objective]) => objective === id).map(([slot]) => slot).sort(),
    playerNames: [...state.scores.playerNames.get(id) ?? []].sort(([a], [b]) => a.localeCompare(b))})});
  for (const [id, value] of state.storage.values) result.set(`storage:${id}`, {kind: "storage", id, data: serializeStorage(value)});
  for (const [id, progress] of state.advancements.progress) {
    result.set(`advancement:${id}`, {kind: "advancement", id,
      data: JSON.stringify([...progress].sort(([a], [b]) => a.localeCompare(b)).map(([advancement, criteria]) =>
        [advancement, [...criteria].sort()]))});
  }
  const schedule = state.schedule.snapshot();
  if (schedule.tick || schedule.entries.length) result.set(`schedule:${scheduleId}`, {kind: "schedule", id: scheduleId, data: JSON.stringify(schedule)});
  return result;
}
/** Restore only the committed index. Missing or malformed committed data is an error. */
export function restoreState(properties: Properties, host?: ExecutionHost): RuntimeState | undefined {
  const committed = readIndex(properties); if (!committed) return undefined;
  const {index} = committed;
  const state = new RuntimeState(host);
  for (const e of index.entries) {
    const data = payload(properties, e);
    if (e.kind === "storage") state.storage.values.set(e.id, deserializeStorage(data));
    else if (e.kind === "advancement") state.advancements.restorePlayer(e.id, JSON.parse(data));
    else if (e.kind === "schedule") state.schedule.restore(JSON.parse(data));
    else {
      const decoded = JSON.parse(data);
      // Older generations store just the array of values.
      const scores: unknown = Array.isArray(decoded) ? decoded : decoded?.scores;
      if (!Array.isArray(scores)) throw Error(`invalid scores ${e.id}`);
      state.scores.addObjective(e.id, e.criterion);
      if (!Array.isArray(decoded)) {
        if (typeof decoded.displayName !== "string" || !Array.isArray(decoded.slots) || !decoded.slots.every((slot: unknown) => ["sidebar", "list", "below_name"].includes(String(slot))) || !Array.isArray(decoded.playerNames)) throw Error(`invalid display metadata ${e.id}`);
        state.scores.displayNames.set(e.id, decoded.displayName);
        for (const slot of decoded.slots) {
          if (state.scores.displaySlots.has(slot)) throw Error(`duplicate display slot ${slot}`);
          state.scores.displaySlots.set(slot, e.id);
        }
        for (const pair of decoded.playerNames) {
          if (!Array.isArray(pair) || pair.length !== 2 || pair.some((value: unknown) => typeof value !== "string") || state.scores.playerNames.get(e.id)!.has(pair[0])) throw Error(`invalid player display name ${e.id}`);
          state.scores.playerNames.get(e.id)!.set(pair[0], pair[1]);
        }
      }
      for (const holder of e.enabled ?? []) state.scores.triggers.get(e.id)!.add(holder);
      const seen = new Set<string>();
      for (const pair of scores) {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || seen.has(pair[0]) || !state.scores.set(pair[0], e.id, pair[1])) throw Error(`invalid scores ${e.id}`);
        seen.add(pair[0]);
      }
    }
  }
  return state;
}
/** Commit changed units together; a failed write leaves the previous marker untouched. */
export function commitState(properties: Properties, state: RuntimeState): void {
  try {
    const committed = readIndex(properties);
    const previous = committed?.index;
    const generation = (previous?.generation ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) throw Error("generation exhausted");
    const old = new Map((previous?.entries ?? []).map(e => [`${e.kind}:${e.id}`, e]));
    const entries: Entry[] = []; let slot = 0;
    for (const [name, unit] of [...units(state)].sort(([a], [b]) => a.localeCompare(b))) {
      const prior = old.get(name);
      const criterion = unit.kind === "score" ? state.scores.triggers.has(unit.id) ? "trigger" : state.scores.eventCriteria.get(unit.id) : undefined;
      const enabled = criterion === "trigger" ? [...state.scores.triggers.get(unit.id)!].sort() : undefined;
      if (prior && JSON.stringify(prior.enabled) === JSON.stringify(enabled) && prior.criterion === criterion && payload(properties, prior) === unit.data) { entries.push(prior); continue; }
      const chunks = splitUtf8(unit.data);
      const entry: Entry = {kind: unit.kind, id: unit.id, generation, slot: slot++, chunks: chunks.length, ...(criterion && {criterion}), ...(enabled && {enabled})};
      chunks.forEach((chunk, i) => properties.set(key(generation, entry.slot, i), chunk));
      entries.push(entry);
    }
    if (previous && entries.length === previous.entries.length && entries.every((entry, i) => entry === previous.entries[i])) return;
    const index: Index = {version: 1, generation, entries};
    const chunks = splitUtf8(JSON.stringify(index));
    chunks.forEach((chunk, i) => properties.set(indexKey(generation, i), chunk));
    const encoded = JSON.stringify({version: 2, generation, chunks: chunks.length} satisfies Marker);
    if (splitUtf8(encoded).length !== 1) throw Error("state commit marker exceeds dynamic property capacity");
    properties.set(marker, encoded);
    for (let i = 0; i < (committed?.chunks ?? 0); i++) properties.set(indexKey(previous!.generation, i), undefined);
    const retained = new Set(entries.map(e => `${e.generation}:${e.slot}`));
    for (const e of previous?.entries ?? []) if (!retained.has(`${e.generation}:${e.slot}`)) {
      for (let i = 0; i < e.chunks; i++) properties.set(key(e.generation, e.slot, i), undefined);
    }
  } catch (error) { throw Error(`state persistence failed: ${String(error)}`); }
}
export function restoreOrInitialize(properties: Properties, initial: () => RuntimeState): RuntimeState {
  const restored = restoreState(properties);
  if (restored) return restored;
  const state = initial(); commitState(properties, state); return state;
}
