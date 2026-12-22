import { expect, it } from "vitest";
import { scoreboardView, serializeStorage } from "@je2be/core/host";
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { nbt } from "../../core/src/nbt/nbt.ts";
import { commitState, restoreState, splitUtf8, type CommitProfile, type Properties } from "./persistence.ts";

/** Counts dynamic-property calls and can fail one chosen write (#573). */
class Counting implements Properties {
  values = new Map<string, string>();
  gets = 0; sets: string[] = []; deletes: string[] = [];
  failOn?: (key: string, value: string | undefined) => boolean;
  get(key: string) { this.gets++; return this.values.get(key); }
  set(key: string, value?: string) {
    if (this.failOn?.(key, value)) throw Error(`injected failure ${key}`);
    if (value === undefined) { this.deletes.push(key); this.values.delete(key); } else { this.sets.push(key); this.values.set(key, value); }
  }
  reset() { this.gets = 0; this.sets = []; this.deletes = []; }
}
const view = (state: RuntimeState) => ({
  scores: scoreboardView(state.scores),
  storage: [...state.storage.values].map(([id, value]) => [id, serializeStorage(value)]).sort(([a], [b]) => a!.localeCompare(b!)),
  schedule: state.schedule.snapshot(),
  advancements: [...state.advancements.progress].map(([player, progress]) =>
    [player, [...progress].map(([id, criteria]) => [id, [...criteria].sort()]).sort()]).sort(),
});
const expectRestored = (properties: Properties, state: RuntimeState) => expect(view(restoreState(properties)!)).toEqual(view(state));
const advance = (state: RuntimeState, ticks = 1) => { for (let i = 0; i < ticks; i++) for (const _ of state.schedule.advanceTick()) { /* dropped */ } };
const committedTick = (properties: Properties) => restoreState(properties)!.schedule.tick;
const clockKey = "je2be:state:clock";
const chunkSlots = (keys: string[]) => keys.filter(k => /^je2be:state:\d+:\d+:\d+$/.test(k));

function build(objectives: number, holders: number, storageRecords: number): RuntimeState {
  const state = new RuntimeState();
  for (let o = 0; o < objectives; o++) {
    state.scores.addObjective(`objective${o}`);
    for (let h = 0; h < holders; h++) state.scores.set(`#holder${h}`, `objective${o}`, h);
  }
  for (const id of ["bench:a", "bench:b"]) {
    const value = nbt.compound({counter: nbt.int(0)});
    for (let i = 0; i < storageRecords; i++) value.value.set(`entity${i}`, nbt.compound({id: nbt.int(i), data: nbt.string("x".repeat(240))}));
    state.storage.values.set(id, value);
  }
  return state;
}

it("an unchanged commit reads only the marker and writes nothing, whatever the state's size (#573)", () => {
  const counts = [];
  for (const [objectives, holders, records] of [[0, 0, 0], [12, 18, 150], [120, 180, 1500]] as const) {
    const fake = new Counting(), state = build(objectives, holders, records);
    commitState(fake, state);
    fake.reset();
    for (let i = 0; i < 3; i++) commitState(fake, state);
    counts.push({gets: fake.gets, sets: fake.sets.length, deletes: fake.deletes.length});
    expectRestored(fake, state);
  }
  expect(counts).toEqual(Array(3).fill({gets: 3, sets: 0, deletes: 0}));
});

it("one changed value rewrites only its own unit, the index and the marker (#573)", () => {
  const fake = new Counting(), state = build(20, 30, 300);
  commitState(fake, state);
  const before = new Map(fake.values);
  fake.reset();
  state.scores.set("#holder3", "objective7", 999);
  commitState(fake, state);
  expect(fake.gets).toBe(1);
  // The changed objective is written in one slot of the new generation; no other unit's chunk is written.
  expect(new Set(chunkSlots(fake.sets).map(k => k.split(":").slice(0, 4).join(":")))).toEqual(new Set(["je2be:state:2:0"]));
  expect(fake.sets.filter(k => k.startsWith("je2be:state:index:"))).toEqual(["je2be:state:index:2:0"]);
  expect(fake.sets.at(-1)).toBe("je2be:state:commit");
  for (const [k, v] of fake.values) if (before.has(k) && !k.startsWith("je2be:state:index") && k !== "je2be:state:commit") expect(v).toBe(before.get(k));
  expectRestored(fake, state);

  fake.reset();
  state.storage.writable("bench:b").value.set("counter", nbt.int(1));
  commitState(fake, state);
  const written = chunkSlots(fake.sets);
  expect(written.length).toBeGreaterThan(1);
  expect(new Set(written.map(k => k.split(":").slice(0, 4).join(":")))).toEqual(new Set(["je2be:state:3:0"]));
  expectRestored(fake, state);
});

it("a storage read or replacement is re-serialized but written only when its data changed (#573)", () => {
  const fake = new Counting(), state = build(1, 1, 10);
  commitState(fake, state);
  fake.reset();
  state.storage.get("bench:a");
  commitState(fake, state);
  expect({gets: fake.gets, sets: fake.sets.length}).toEqual({gets: 1, sets: 0});
  // A removal through get, as `data remove storage` does.
  state.storage.get("bench:a").value.delete("entity3");
  commitState(fake, state);
  expectRestored(fake, state);
  // Replacing the compound without get or writable is found by identity.
  state.storage.values.set("bench:b", nbt.compound({replaced: nbt.byte(1)}));
  commitState(fake, state);
  expectRestored(fake, state);
  state.storage.values.delete("bench:b");
  commitState(fake, state);
  expectRestored(fake, state);
});

it("deletion, an empty state and the first commit after restoreState keep the committed generation consistent (#573)", () => {
  const fake = new Counting(), state = build(3, 4, 5);
  state.scores.addObjective("trig", "trigger");
  state.scores.set("Alice", "trig", 1);
  state.scores.setTriggerEnabled("Alice", "trig", true);
  state.scores.setPlayerName("Alice", "trig", "Alias");
  state.scores.setDisplaySlot("sidebar", "trig");
  commitState(fake, state);
  state.scores.setDisplaySlot("sidebar", "objective1");
  state.scores.setTriggerEnabled("Alice", "trig", false);
  commitState(fake, state);
  expectRestored(fake, state);
  state.scores.removeScore("#holder0", "objective0");
  state.scores.reset("Alice");
  commitState(fake, state);
  expectRestored(fake, state);
  state.scores.removeObjective("objective2");
  commitState(fake, state);
  expectRestored(fake, state);
  for (const id of [...state.scores.objectives.keys()]) state.scores.removeObjective(id);
  state.storage.values.clear();
  commitState(fake, state);
  expectRestored(fake, state);
  // Only the schedule unit, which every generation has (#877), is left.
  expect([...fake.values.keys()].filter(k => k !== "je2be:state:commit" && !k.startsWith("je2be:state:index:"))).toEqual(["je2be:state:1:0:0"]);

  // A restored state verifies the stored units once, then reuses them.
  const source = build(4, 5, 20);
  commitState(fake, source);
  const restored = restoreState(fake)!;
  fake.reset();
  commitState(fake, restored);
  expect(fake.gets).toBeGreaterThan(1);
  expect(fake.sets).toEqual([]);
  fake.reset();
  commitState(fake, restored);
  expect({gets: fake.gets, sets: fake.sets.length}).toEqual({gets: 1, sets: 0});
  restored.scores.set("#holder1", "objective1", -5);
  commitState(fake, restored);
  expectRestored(fake, restored);
});

it("after a failed write the next commit trusts nothing it kept and checks every unit (#573)", () => {
  for (const failing of ["chunk", "index", "marker", "delete"] as const) {
    const fake = new Counting(), state = build(5, 5, 200);
    commitState(fake, state);
    state.scores.set("#holder1", "objective1", 77);
    state.storage.writable("bench:a").value.set("counter", nbt.int(9));
    let failed = false;
    fake.failOn = (key, value) => {
      if (failed) return false;
      const hit = failing === "chunk" ? /^je2be:state:2:1:1$/.test(key) : failing === "index" ? key.startsWith("je2be:state:index:2") :
        failing === "marker" ? key === "je2be:state:commit" : value === undefined;
      return failed = hit;
    };
    expect(() => commitState(fake, state), failing).toThrow("injected failure");
    fake.failOn = undefined;
    if (failing !== "delete") expect(restoreState(fake)!.scores.get("#holder1", "objective1"), failing).toBe(1);
    fake.reset();
    commitState(fake, state);
    // Every unit was read back, not just the marker.
    expect(fake.gets, failing).toBeGreaterThan(5);
    expectRestored(fake, state);
    fake.reset();
    commitState(fake, state);
    expect({gets: fake.gets, sets: fake.sets.length}, failing).toEqual({gets: 1, sets: 0});
  }
});

it("a commit by another state or a cleared store is detected through the marker (#573)", () => {
  const fake = new Counting(), a = build(2, 2, 3), b = build(3, 1, 1);
  commitState(fake, a);
  commitState(fake, b);
  b.scores.set("#holder0", "objective0", 5);
  commitState(fake, a);
  expectRestored(fake, a);
  fake.values.clear();
  commitState(fake, a);
  expectRestored(fake, a);
  // The same store under another Properties object is checked in full.
  const other: Properties = {get: key => fake.get(key), set: (key, value) => fake.set(key, value)};
  fake.reset();
  commitState(other, a);
  expect(fake.gets).toBeGreaterThan(1);
});

it("a tick that moves only the clock writes one small property, not the index, marker or units (#877)", () => {
  for (const pending of [false, true]) {
    const fake = new Counting(), state = build(120, 18, 50);
    if (pending) state.schedule.schedule({id: "bench:later", tag: false}, 1000, false);
    commitState(fake, state);
    const before = new Map(fake.values);
    for (let i = 1; i <= 5; i++) {
      advance(state);
      fake.reset();
      commitState(fake, state);
      expect({gets: fake.gets, sets: fake.sets, deletes: fake.deletes}).toEqual({gets: 1, sets: [clockKey], deletes: []});
      expect(committedTick(fake)).toBe(i);
    }
    fake.values.forEach((value, key) => { if (key !== clockKey) expect(value).toBe(before.get(key)); });
    expectRestored(fake, state);
  }
});

it("a queue change or another unit's change commits the tick with a new generation (#877)", () => {
  const fake = new Counting(), state = build(10, 10, 50);
  commitState(fake, state);
  advance(state, 3);
  commitState(fake, state);
  // Another unit changes: the schedule unit is rewritten with the current tick and the old clock no longer counts.
  advance(state);
  state.scores.set("#holder1", "objective1", 9);
  fake.reset();
  commitState(fake, state);
  expect(new Set(chunkSlots(fake.sets)).size).toBe(2);
  expect(fake.sets).not.toContain(clockKey);
  expectRestored(fake, state);
  // Registration, idle ticks, the due tick, then idle again.
  state.schedule.schedule({id: "test:later", tag: false}, 7, false);
  for (let i = 0; i < 5; i++) {
    commitState(fake, state);
    expectRestored(fake, state);
    advance(state);
  }
  // A restart between idle ticks continues from the committed clock and keeps the callback's due tick.
  state.schedule.schedule({id: "test:later", tag: false}, 12, false);
  commitState(fake, state);
  advance(state);
  commitState(fake, state);
  const restarted = restoreState(fake)!;
  expect(restarted.schedule.snapshot()).toEqual({tick: 10, entries: [{id: "test:later", tag: false, dueTick: 12}]});
  fake.reset();
  commitState(fake, restarted);
  expect({sets: fake.sets, deletes: fake.deletes}).toEqual({sets: [], deletes: []});
  advance(restarted);
  commitState(fake, restarted);
  expect(fake.sets).toEqual([clockKey]);
  expect([...restarted.schedule.advanceTick()]).toEqual([{id: "test:later", tag: false}]);
});

it("failures around the clock keep the last committed tick, and a clock of another generation is ignored (#877)", () => {
  const fake = new Counting(), state = build(3, 3, 3);
  commitState(fake, state);
  advance(state, 2);
  commitState(fake, state);
  advance(state);
  fake.failOn = key => key === clockKey;
  expect(() => commitState(fake, state)).toThrow("injected failure");
  expect(committedTick(fake)).toBe(2);
  // A new generation whose marker fails leaves the previous generation with its clock.
  state.scores.set("#holder0", "objective0", 9);
  fake.failOn = key => key === "je2be:state:commit";
  expect(() => commitState(fake, state)).toThrow("injected failure");
  expect(committedTick(fake)).toBe(2);
  fake.failOn = undefined;
  commitState(fake, state);
  expect(committedTick(fake)).toBe(3);

  // A clock ahead of the marker never takes effect, not even once its generation number is committed.
  const generation = JSON.parse(fake.values.get("je2be:state:commit")!).generation;
  fake.values.set(clockKey, JSON.stringify({generation: generation + 1, tick: 500}));
  const restored = restoreState(fake)!;
  expect(restored.schedule.tick).toBe(3);
  restored.scores.set("#holder0", "objective0", 10);
  commitState(fake, restored);
  expect(committedTick(fake)).toBe(3);

  for (const bad of ["5", "null", `{"generation":${generation + 1},"tick":-1}`, `{"generation":${generation + 1},"tick":1}`]) {
    fake.values.set(clockKey, bad);
    expect(() => restoreState(fake), bad).toThrow("invalid state clock");
  }
});

it("reads a generation saved before the clock property and one without a schedule unit (#877)", () => {
  const fake = new Counting();
  const save = (entries: object[]) => fake.values.set("je2be:state:commit", JSON.stringify({version: 1, generation: 1, entries}));
  save([{kind: "schedule", id: "queue", generation: 1, slot: 0, chunks: 1}]);
  fake.values.set("je2be:state:1:0:0", '{"tick":40,"entries":[{"id":"test:a","tag":false,"dueTick":50}]}');
  const state = restoreState(fake)!;
  advance(state);
  commitState(fake, state);
  expect(fake.sets).toEqual([clockKey]);
  expect(restoreState(fake)!.schedule.snapshot()).toEqual({tick: 41, entries: [{id: "test:a", tag: false, dueTick: 50}]});
  fake.values.clear();
  save([]);
  const empty = restoreState(fake)!;
  advance(empty);
  commitState(fake, empty);
  expect(committedTick(fake)).toBe(1);
});

it("serializes only the advancements of players whose progress changed (#877)", () => {
  const fake = new Counting(), state = new RuntimeState();
  state.advancements.setDefinitions(new Map([["test:a", {criteria: ["x", "y"], requirements: [["x"], ["y"]]}]]));
  for (const player of ["alice", "bob", "carol"]) state.advancements.change(player, "test:a", true, "x");
  commitState(fake, state);
  // The schedule unit is always compared; the rest of the count is advancements.
  const commit = () => {
    const profile: CommitProfile = {readMs: 0, serializeMs: 0, splitMs: 0, writeMs: 0, deleteMs: 0, serialized: 0};
    fake.reset();
    advance(state);
    commitState(fake, state, profile);
    expectRestored(fake, state);
    return profile.serialized - 1;
  };
  expect(commit()).toBe(0);
  expect(fake.sets).toEqual([clockKey]);
  // Granting what is already achieved changes nothing.
  state.advancements.change("alice", "test:a", true, "x");
  expect(commit()).toBe(0);
  state.advancements.change("bob", "test:a", true, "y");
  expect(commit()).toBe(1);
  state.advancements.change("carol", "test:a", false);
  expect(commit()).toBe(0);
  expect(restoreState(fake)!.advancements.progress.has("carol")).toBe(false);
  state.advancements.change("carol", "test:a", true);
  expect(commit()).toBe(1);
  expect(commit()).toBe(0);
});

it("random changes and injected failures always restore to the last successful commit (#573)", () => {
  let seed = 573;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const fake = new Counting(), state = new RuntimeState();
  state.advancements.setDefinitions(new Map([["test:a", {criteria: ["x", "y"], requirements: [["x"], ["y"]]}]]));
  let committed = view(state);
  for (let step = 0; step < 600; step++) {
    const objective = `o${Math.floor(random() * 6)}`, holder = `h${Math.floor(random() * 5)}`, storageId = `s:${Math.floor(random() * 3)}`;
    switch (Math.floor(random() * 13)) {
      case 0: state.scores.addObjective(objective, pick(["dummy", "trigger", "deathCount"])); break;
      case 1: state.scores.removeObjective(objective); break;
      case 2: case 3: state.scores.set(holder, objective, Math.floor(random() * 5)); break;
      case 4: state.scores.reset(holder, random() < .5 ? objective : undefined); break;
      case 5: state.scores.setDisplaySlot(pick(["sidebar", "list"]), random() < .8 && state.scores.objectives.has(objective) ? objective : undefined); break;
      case 6: if (state.scores.objectives.has(objective)) state.scores.setDisplayName(objective, pick(["A", "B"])); break;
      case 7: state.scores.setPlayerName(holder, objective, pick(["X", undefined])); state.scores.setTriggerEnabled(holder, objective, random() < .5); break;
      case 8: state.storage.writable(storageId).value.set(pick(["a", "b"]), nbt.int(Math.floor(random() * 3))); break;
      case 9: if (random() < .5) state.storage.values.delete(storageId); else state.storage.get(storageId).value.delete("a"); break;
      case 10: advance(state); break;
      case 11: state.advancements.change(holder, "test:a", random() < .5, pick(["x", "y", undefined])); break;
      case 12: state.schedule.schedule({id: "test:f", tag: false}, state.schedule.tick + 1 + Math.floor(random() * 9), random() < .5); break;
    }
    if (random() < .15) {
      let writes = 0; const failAt = Math.floor(random() * 4);
      fake.failOn = () => writes++ === failAt;
    }
    try { commitState(fake, state); committed = view(state); } catch (error) {
      expect(String(error)).toContain("injected failure");
      // A failure before the marker keeps the previous commit; one while deleting old chunks comes after it.
      const restored = view(restoreState(fake)!);
      expect([committed, view(state)], `step ${step}`).toContainEqual(restored);
      committed = restored;
    }
    fake.failOn = undefined;
    expect(view(restoreState(fake)!), `step ${step}`).toEqual(committed);
  }
});

it("splitUtf8 cuts exactly where the per-code-point version did (#573)", () => {
  const reference = (text: string) => {
    const chunks: string[] = []; let part = "", size = 0;
    for (const c of text) {
      const n = c.codePointAt(0)!;
      const bytes = n < 0x80 ? 1 : n < 0x800 ? 2 : n < 0x10000 ? 3 : 4;
      if (size + bytes > 32767) { chunks.push(part); part = ""; size = 0; }
      part += c; size += bytes;
    }
    chunks.push(part); return chunks;
  };
  let seed = 401;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const alphabet = ["a", "é", "あ", "🌍", "\ud800", "\udc00", "\ud83c", "x"];
  const texts = ["", "a", "🌍".repeat(8192), "a".repeat(32767), "a".repeat(32766) + "🌍", "a".repeat(32766) + "\ud800", "é".repeat(20000) + "\udc00", "a".repeat(100000), "a".repeat(65534), "a".repeat(40000) + "é".repeat(30000) + "a".repeat(70000)];
  for (let n = 0; n < 40; n++) {
    let text = "";
    const length = Math.floor(random() * 90000);
    while (text.length < length) text += alphabet[Math.floor(random() * alphabet.length)]!.repeat(1 + Math.floor(random() * 50));
    texts.push(text);
  }
  for (const text of texts) expect(splitUtf8(text)).toEqual(reference(text));
});
