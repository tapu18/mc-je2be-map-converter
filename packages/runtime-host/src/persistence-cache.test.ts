import { expect, it } from "vitest";
import { scoreboardView, serializeStorage } from "@je2be/core/host";
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { nbt } from "../../core/src/nbt/nbt.ts";
import { commitState, restoreState, splitUtf8, type Properties } from "./persistence.ts";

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
});
const expectRestored = (properties: Properties, state: RuntimeState) => expect(view(restoreState(properties)!)).toEqual(view(state));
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
  expect([...fake.values.keys()].filter(k => k !== "je2be:state:commit" && !k.startsWith("je2be:state:index:"))).toEqual([]);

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

it("a schedule that advances every tick rewrites only the schedule unit (#573)", () => {
  const fake = new Counting(), state = build(10, 10, 50);
  state.schedule.schedule({id: "bench:later", tag: false}, 1000, false);
  commitState(fake, state);
  for (let i = 0; i < 3; i++) {
    for (const _ of state.schedule.advanceTick()) { /* no callback is due */ }
    fake.reset();
    commitState(fake, state);
    expect(fake.gets).toBe(1);
    expect(chunkSlots(fake.sets)).toHaveLength(1);
    expect(chunkSlots(fake.deletes)).toHaveLength(1);
  }
  expectRestored(fake, state);
});

it("random changes and injected failures always restore to the last successful commit (#573)", () => {
  let seed = 573;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const fake = new Counting(), state = new RuntimeState();
  let committed = view(state);
  for (let step = 0; step < 600; step++) {
    const objective = `o${Math.floor(random() * 6)}`, holder = `h${Math.floor(random() * 5)}`, storageId = `s:${Math.floor(random() * 3)}`;
    switch (Math.floor(random() * 11)) {
      case 0: state.scores.addObjective(objective, pick(["dummy", "trigger", "deathCount"])); break;
      case 1: state.scores.removeObjective(objective); break;
      case 2: case 3: state.scores.set(holder, objective, Math.floor(random() * 5)); break;
      case 4: state.scores.reset(holder, random() < .5 ? objective : undefined); break;
      case 5: state.scores.setDisplaySlot(pick(["sidebar", "list"]), random() < .8 && state.scores.objectives.has(objective) ? objective : undefined); break;
      case 6: if (state.scores.objectives.has(objective)) state.scores.setDisplayName(objective, pick(["A", "B"])); break;
      case 7: state.scores.setPlayerName(holder, objective, pick(["X", undefined])); state.scores.setTriggerEnabled(holder, objective, random() < .5); break;
      case 8: state.storage.writable(storageId).value.set(pick(["a", "b"]), nbt.int(Math.floor(random() * 3))); break;
      case 9: if (random() < .5) state.storage.values.delete(storageId); else state.storage.get(storageId).value.delete("a"); break;
      case 10: for (const _ of state.schedule.advanceTick()) { /* no callback */ } break;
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
