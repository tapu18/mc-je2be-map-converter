import { bossbarNbt, deserializeStorage, readBossbarNbt, serializeStorage, RuntimeState, eventCriterion, type ExecutionHost } from "@je2be/core/host";

/** Minimal synchronous dynamic-property interface, also usable by a Node fake. */
export interface Properties {
  get(key: string): unknown;
  set(key: string, value?: string): void;
}
type Entry = { kind: "score" | "storage" | "schedule" | "advancement" | "bossbar"; id: string; generation: number; chunks: number; slot: number; criterion?: string; enabled?: string[] };
type Index = { version: 1; generation: number; entries: Entry[] };
type Marker = { version: 2; generation: number; chunks: number };
const indexKey = (generation: number, chunk: number) => `je2be:state:index:${generation}:${chunk}`;
const marker = "je2be:state:commit";
const scheduleId = "queue";
/**
 * The logical tick of the committed generation when only the clock has moved since (#877): {"generation", "tick"}.
 * It counts only while its generation is the committed one; otherwise the schedule unit's own tick does. A runtime that
 * does not know this property resumes from that older tick with the same queue.
 */
const clockKey = "je2be:state:clock";
type Clock = {generation: number; tick: number};
const key = (generation: number, slot: number, chunk: number) => `je2be:state:${generation}:${slot}:${chunk}`;

const chunkBytes = 32767;
const nonAscii = /[^\x00-\x7f]/;
/** Splits without separating surrogate pairs and without relying on Node or DOM APIs. */
export function splitUtf8(text: string): string[] {
  // Greedy: a chunk ends before the character that would exceed chunkBytes. An ASCII window is taken whole, otherwise
  // UTF-16 code units are scanned; a lone surrogate counts as 3 bytes. Per-character concatenation took 160 ms for
  // 700 KB in BDS (#573).
  const chunks: string[] = [];
  for (let start = 0; ;) {
    const window = text.slice(start, start + chunkBytes);
    let end = start + window.length;
    if (nonAscii.test(window)) {
      let size = 0;
      for (end = start; end < text.length;) {
        const unit = text.charCodeAt(end);
        const pair = unit >= 0xd800 && unit <= 0xdbff && end + 1 < text.length && (text.charCodeAt(end + 1) & 0xfc00) === 0xdc00;
        const bytes = unit < 0x80 ? 1 : unit < 0x800 ? 2 : pair ? 4 : 3;
        if (size + bytes > chunkBytes) break;
        size += bytes; end += pair ? 2 : 1;
      }
    }
    chunks.push(end === start + window.length ? window : text.slice(start, end));
    if (end === text.length) return chunks;
    start = end;
  }
}
function readIndex(properties: Properties, raw = properties.get(marker)): {index: Index; chunks: number} | undefined {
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
    if ((e.kind !== "score" && e.kind !== "storage" && e.kind !== "advancement" && e.kind !== "bossbar" && !(e.kind === "schedule" && e.id === scheduleId)) || typeof e.id !== "string" || !Number.isSafeInteger(e.generation) || e.generation < 1 || e.generation > index.generation || !Number.isSafeInteger(e.slot) || e.slot < 0 || !Number.isSafeInteger(e.chunks) || e.chunks < 1 || !validCriterion || (e.enabled !== undefined && (e.criterion !== "trigger" || !Array.isArray(e.enabled) || !e.enabled.every(x => typeof x === "string"))) || seen.has(`${e.kind}:${e.id}`)) throw Error("invalid state index entry");
    seen.add(`${e.kind}:${e.id}`);
  }
  return {index, chunks: committed.version === 2 ? committed.chunks : 0};
}
function readClock(properties: Properties): Clock | undefined {
  const raw = properties.get(clockKey);
  if (raw === undefined) return undefined;
  const clock = typeof raw === "string" ? JSON.parse(raw) as Clock | null : null;
  if (!clock || !Number.isSafeInteger(clock.generation) || clock.generation < 1 || !Number.isSafeInteger(clock.tick) || clock.tick < 0) throw Error("invalid state clock");
  return clock;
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
type Unit = {name: string; kind: Entry["kind"]; id: string};
/** Every unit of the state in commit order, without serializing any of them. */
function unitNames(state: RuntimeState): Unit[] {
  const result: Unit[] = [];
  for (const id of state.scores.objectives.keys()) result.push({name: `score:${id}`, kind: "score", id});
  for (const id of state.storage.values.keys()) result.push({name: `storage:${id}`, kind: "storage", id});
  for (const id of state.advancements.progress.keys()) result.push({name: `advancement:${id}`, kind: "advancement", id});
  for (const id of state.bossbars.bars.keys()) result.push({name: `bossbar:${id}`, kind: "bossbar", id});
  // Always present, so that the clock can start without writing the index again (#877).
  result.push({name: `schedule:${scheduleId}`, kind: "schedule", id: scheduleId});
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
function serializeUnit(state: RuntimeState, {kind, id}: Unit): string {
  if (kind === "score") return JSON.stringify({scores: [...state.scores.objectives.get(id)!].sort(([a], [b]) => a.localeCompare(b)), displayName: state.scores.displayNames.get(id) ?? id,
    slots: [...state.scores.displaySlots].filter(([, objective]) => objective === id).map(([slot]) => slot).sort(),
    playerNames: [...state.scores.playerNames.get(id) ?? []].sort(([a], [b]) => a.localeCompare(b))});
  if (kind === "storage") return serializeStorage(state.storage.values.get(id)!);
  if (kind === "bossbar") return serializeStorage(bossbarNbt(state.bossbars.get(id)!));
  if (kind === "advancement") return JSON.stringify([...state.advancements.progress.get(id)!].sort(([a], [b]) => a.localeCompare(b)).map(([advancement, criteria]) =>
    [advancement, [...criteria].sort()]));
  return JSON.stringify(state.schedule.snapshot());
}
/** Restore only the committed index. Missing or malformed committed data is an error. */
export function restoreState(properties: Properties, host?: ExecutionHost): RuntimeState | undefined {
  const committed = readIndex(properties); if (!committed) return undefined;
  const {index} = committed;
  const clock = readClock(properties);
  const state = new RuntimeState(host);
  for (const e of index.entries) {
    const data = payload(properties, e);
    if (e.kind === "storage") state.storage.values.set(e.id, deserializeStorage(data));
    else if (e.kind === "bossbar") state.bossbars.restore(e.id, readBossbarNbt(deserializeStorage(data)));
    else if (e.kind === "advancement") state.advancements.restorePlayer(e.id, JSON.parse(data));
    else if (e.kind === "schedule") {
      const schedule = JSON.parse(data);
      if (clock?.generation === index.generation) {
        if (clock.tick < schedule.tick) throw Error("invalid state clock");
        schedule.tick = clock.tick;
      }
      state.schedule.restore(schedule);
    }
    else {
      const decoded = JSON.parse(data);
      // Older generations store just the array of values.
      const scores: unknown = Array.isArray(decoded) ? decoded : decoded?.scores;
      if (!Array.isArray(scores)) throw Error(`invalid scores ${e.id}`);
      state.scores.addObjective(e.id, e.criterion);
      if (!Array.isArray(decoded)) {
        if (typeof decoded.displayName !== "string" || !Array.isArray(decoded.slots) || !decoded.slots.every((slot: unknown) => ["sidebar", "list", "below_name"].includes(String(slot))) || !Array.isArray(decoded.playerNames)) throw Error(`invalid display metadata ${e.id}`);
        state.scores.setDisplayName(e.id, decoded.displayName);
        for (const slot of decoded.slots) {
          if (state.scores.displaySlots.has(slot)) throw Error(`duplicate display slot ${slot}`);
          state.scores.setDisplaySlot(slot, e.id);
        }
        for (const pair of decoded.playerNames) {
          if (!Array.isArray(pair) || pair.length !== 2 || pair.some((value: unknown) => typeof value !== "string") || state.scores.playerNames.get(e.id)!.has(pair[0])) throw Error(`invalid player display name ${e.id}`);
          state.scores.setPlayerName(pair[0], e.id, pair[1]);
        }
      }
      for (const holder of e.enabled ?? []) if (!state.scores.setTriggerEnabled(holder, e.id, true)) throw Error(`invalid trigger flag ${e.id}`);
      const seen = new Set<string>();
      for (const pair of scores) {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || seen.has(pair[0]) || !state.scores.set(pair[0], e.id, pair[1])) throw Error(`invalid scores ${e.id}`);
        seen.add(pair[0]);
      }
    }
  }
  return state;
}
/** Optional time breakdown of one commit in ms (Date.now, 1 ms resolution), for measurement only (#573). */
export type CommitProfile = {readMs: number; serializeMs: number; splitMs: number; writeMs: number; deleteMs: number; serialized: number};
type Committed = {entry: Entry; data: string; storage?: unknown};
/**
 * What the last successful commit of a state wrote, kept in memory (#573). It is trusted only for the same Properties
 * object and while the stored commit marker still equals `marker`; any other value (another state's commit, a cleared world) falls back to reading back
 * every unit. A failed commit drops it.
 */
type CommitCache = {properties: Properties; marker: string; index: Index; indexChunks: number; units: Map<string, Committed>; tick: number};
const caches = new WeakMap<RuntimeState, CommitCache>();
const timed = <T>(profile: CommitProfile | undefined, field: "readMs" | "serializeMs" | "splitMs" | "writeMs" | "deleteMs", run: () => T): T => {
  if (!profile) return run();
  const start = Date.now();
  try { return run(); } finally { profile[field] += Date.now() - start; }
};
/**
 * Commit changed units together; a failed write leaves the previous marker untouched.
 * Objectives, players' advancements and boss bars without a change mark (takeChanged) and storage IDs neither touched
 * (StorageState.takeTouched) nor replaced are reused from the last commit without serializing them or reading the
 * stored chunks back. When only the logical tick moved, only the clock property is written (#877).
 */
export function commitState(properties: Properties, state: RuntimeState, profile?: CommitProfile): void {
  const cache = caches.get(state);
  caches.delete(state);
  const changedScores = state.scores.takeChanged(), touchedStorage = state.storage.takeTouched(), changedPlayers = state.advancements.takeChanged(), changedBars = state.bossbars.takeChanged();
  try {
    const raw = timed(profile, "readMs", () => properties.get(marker));
    const trusted = cache !== undefined && cache.properties === properties && raw === cache.marker ? cache : undefined;
    const committed = trusted ? {index: trusted.index, chunks: trusted.indexChunks} : timed(profile, "readMs", () => readIndex(properties, raw));
    const previous = committed?.index;
    const generation = (previous?.generation ?? 0) + 1;
    if (!Number.isSafeInteger(generation)) throw Error("generation exhausted");
    const clock = trusted ? undefined : timed(profile, "readMs", () => readClock(properties));
    // A clock of any other generation must not come into effect when that generation is committed.
    if (clock && clock.generation !== previous?.generation) timed(profile, "deleteMs", () => properties.set(clockKey, undefined));
    const tick = state.schedule.tick;
    let committedTick = trusted?.tick;
    /** The queue is unchanged, but the tick in its stored unit is old. Rewritten only if this becomes a new generation. */
    let staleSchedule: {at: number; unit: Unit; data: string} | undefined;
    const old = new Map((previous?.entries ?? []).map(e => [`${e.kind}:${e.id}`, e]));
    const entries: Entry[] = []; const units = new Map<string, Committed>(); let slot = 0;
    const write = ({name, kind, id}: Unit, data: string, extra: Pick<Entry, "criterion" | "enabled">, storage?: unknown): Entry => {
      const chunks = timed(profile, "splitMs", () => splitUtf8(data));
      const entry: Entry = {kind, id, generation, slot: slot++, chunks: chunks.length, ...extra};
      timed(profile, "writeMs", () => chunks.forEach((chunk, i) => properties.set(key(generation, entry.slot, i), chunk)));
      units.set(name, {entry, data, storage});
      return entry;
    };
    for (const unit of unitNames(state)) {
      const prior = old.get(unit.name);
      const kept = trusted?.units.get(unit.name);
      const storage = unit.kind === "storage" ? state.storage.values.get(unit.id) : undefined;
      if (prior && kept && (unit.kind === "score" ? !changedScores.has(unit.id) : unit.kind === "advancement" ? !changedPlayers.has(unit.id) : unit.kind === "bossbar" ? !changedBars.has(unit.id) :
        unit.kind === "storage" && !touchedStorage.has(unit.id) && kept.storage === storage)) {
        entries.push(prior); units.set(unit.name, kept); continue;
      }
      const data = timed(profile, "serializeMs", () => serializeUnit(state, unit));
      if (profile) profile.serialized++;
      if (unit.kind === "schedule" && prior) {
        const stored = kept?.data ?? timed(profile, "readMs", () => payload(properties, prior));
        const {tick: storedTick, entries: queue} = JSON.parse(stored) as ReturnType<RuntimeState["schedule"]["snapshot"]>;
        committedTick ??= clock?.generation === previous!.generation ? clock.tick : storedTick;
        // A clock below its unit's tick is invalid, so an older tick (another state) needs a new generation.
        if (tick >= storedTick && JSON.stringify(queue) === JSON.stringify(state.schedule.snapshot().entries)) {
          if (tick !== storedTick) staleSchedule = {at: entries.length, unit, data};
          entries.push(prior); units.set(unit.name, {entry: prior, data: stored}); continue;
        }
      }
      const criterion = unit.kind === "score" ? state.scores.triggers.has(unit.id) ? "trigger" : state.scores.eventCriteria.get(unit.id) : undefined;
      const enabled = criterion === "trigger" ? [...state.scores.triggers.get(unit.id)!].sort() : undefined;
      if (prior && JSON.stringify(prior.enabled) === JSON.stringify(enabled) && prior.criterion === criterion &&
        (trusted ? kept?.data : timed(profile, "readMs", () => payload(properties, prior))) === data) {
        entries.push(prior); units.set(unit.name, {entry: prior, data, storage}); continue;
      }
      entries.push(write(unit, data, {...(criterion && {criterion}), ...(enabled && {enabled})}, storage));
    }
    if (previous && raw !== undefined && entries.length === previous.entries.length && entries.every((entry, i) => entry === previous.entries[i])) {
      if (tick !== committedTick) {
        const encoded = JSON.stringify({generation: previous.generation, tick} satisfies Clock);
        timed(profile, "writeMs", () => properties.set(clockKey, encoded));
      }
      caches.set(state, {properties, marker: raw as string, index: previous, indexChunks: committed!.chunks, units, tick});
      return;
    }
    if (staleSchedule) entries[staleSchedule.at] = write(staleSchedule.unit, staleSchedule.data, {});
    const index: Index = {version: 1, generation, entries};
    const chunks = timed(profile, "splitMs", () => splitUtf8(JSON.stringify(index)));
    timed(profile, "writeMs", () => chunks.forEach((chunk, i) => properties.set(indexKey(generation, i), chunk)));
    const encoded = JSON.stringify({version: 2, generation, chunks: chunks.length} satisfies Marker);
    if (splitUtf8(encoded).length !== 1) throw Error("state commit marker exceeds dynamic property capacity");
    timed(profile, "writeMs", () => properties.set(marker, encoded));
    timed(profile, "deleteMs", () => {
      for (let i = 0; i < (committed?.chunks ?? 0); i++) properties.set(indexKey(previous!.generation, i), undefined);
      const retained = new Set(entries.map(e => `${e.generation}:${e.slot}`));
      for (const e of previous?.entries ?? []) if (!retained.has(`${e.generation}:${e.slot}`)) {
        for (let i = 0; i < e.chunks; i++) properties.set(key(e.generation, e.slot, i), undefined);
      }
    });
    caches.set(state, {properties, marker: encoded, index, indexChunks: chunks.length, units, tick});
  } catch (error) { throw Error(`state persistence failed: ${String(error)}`); }
}
export function restoreOrInitialize(properties: Properties, initial: () => RuntimeState): RuntimeState {
  const restored = restoreState(properties);
  if (restored) return restored;
  const state = initial(); commitState(properties, state); return state;
}
