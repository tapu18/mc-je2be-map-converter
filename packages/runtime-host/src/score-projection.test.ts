import { beforeEach, expect, it, vi } from "vitest";

type FakeEntity = {id: string; typeId: string; name?: string; isValid: boolean};
type Identity = {type: string; displayName: string; key: string | FakeEntity};
type Participant = string | FakeEntity | Identity;
const keyOf = (participant: Participant) => typeof participant === "string" ? participant : "key" in participant ? participant.key : participant;
const nameOf = (key: string | FakeEntity) => typeof key === "string" ? key : `<${key.name ?? key.id}>`;

/** A BE scoreboard that logs every write in order. */
class Objective {
  readonly scores = new Map<string | FakeEntity, number>();
  constructor(readonly id: string, readonly displayName: string) {}
  hasParticipant(participant: Participant) { return this.scores.has(keyOf(participant)); }
  removeParticipant(participant: Participant) { fake.log.push(`remove ${this.id}/${nameOf(keyOf(participant))}`); return this.scores.delete(keyOf(participant)); }
  setScore(participant: Participant, value: number) { fake.log.push(`set ${this.id}/${nameOf(keyOf(participant))} ${value}`); this.scores.set(keyOf(participant), value); }
  getParticipants(): Identity[] { return [...this.scores.keys()].map(key => ({type: typeof key === "string" ? "FakePlayer" : "Entity", displayName: nameOf(key), key})); }
  getScores() { return this.getParticipants().map(participant => ({participant, score: this.scores.get(participant.key)!})); }
}
const fake = vi.hoisted(() => ({
  log: [] as string[], entities: new Map<string, FakeEntity>(), players: [] as FakeEntity[],
  objectives: new Map<string, Objective>(), slots: new Map<string, Objective>(),
}));
vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  world: {
    getPlayers: () => fake.players,
    getEntity: (id: string) => fake.entities.get(id),
    scoreboard: {
      getObjective: (id: string) => fake.objectives.get(id),
      addObjective: (id: string, label: string) => { fake.log.push(`add ${id} ${label}`); const made = new Objective(id, label); fake.objectives.set(id, made); return made; },
      removeObjective: (target: string | Objective) => {
        const id = typeof target === "string" ? target : target.id;
        fake.log.push(`drop ${id}`);
        for (const [slot, objective] of fake.slots) if (objective.id === id) fake.slots.delete(slot);
        return fake.objectives.delete(id);
      },
      getObjectiveAtDisplaySlot: (slot: string) => { const objective = fake.slots.get(slot); return objective && {objective}; },
      setObjectiveAtDisplaySlot: (slot: string, {objective}: {objective: Objective}) => { fake.log.push(`show ${slot} ${objective.id}`); fake.slots.set(slot, objective); },
      clearObjectiveAtDisplaySlot: (slot: string) => { fake.log.push(`hide ${slot}`); fake.slots.delete(slot); },
    },
  },
}));
import { world } from "@minecraft/server";
import { Scoreboard } from "@je2be/core";
import { FakePlayers, labeledObjective, onlinePlayers, projectDisplaySlots, projectHolder } from "./holders.ts";
import { project, snapshot, type Scores } from "./score-projection.ts";

const LOADED = "-4294967295", UNLOADED = "-8589934591";
const reset = () => {
  fake.log.length = 0; fake.objectives.clear(); fake.slots.clear(); fake.entities.clear();
  fake.players.splice(0, Infinity, {id: "-1", typeId: "minecraft:player", name: "Steve", isValid: true});
  fake.entities.set(LOADED, {id: LOADED, typeId: "minecraft:pig", isValid: true});
};
beforeEach(reset);

/** The projection before #1365, which compared copies of every score. The new one must write the same, in the same order. */
function projectByComparison(before: Scores, after: Scores, deferred: Set<string>): void {
  const players = onlinePlayers();
  for (const id of [...before.objectives.keys()].sort()) if (!after.objectives.has(id)) {
    if (!world.scoreboard.removeObjective(id)) throw Error("objective missing");
    for (const key of deferred) if (key.startsWith(id + "\0")) deferred.delete(key);
  }
  for (const id of [...after.objectives.keys()].sort()) {
    const scores = after.objectives.get(id)!, label = after.displayNames.get(id) ?? id;
    const recreate = !before.objectives.has(id) || before.displayNames.get(id) !== label;
    if (recreate) {
      if (!before.objectives.has(id) && world.scoreboard.getObjective(id)) throw Error("objective already exists");
      labeledObjective(id, label);
    }
    const previous = before.objectives.get(id) ?? new Map<string, number>();
    const changed = [...previous.keys()].filter(holder => !scores.has(holder));
    for (const holder of scores.keys()) if (recreate || previous.get(holder) !== scores.get(holder)) changed.push(holder);
    const objective = world.scoreboard.getObjective(id)!, fakes = new FakePlayers(objective);
    for (const holder of changed.sort()) {
      if (projectHolder(objective, holder, scores.get(holder), players, fakes)) deferred.delete(`${id}\0${holder}`);
      else deferred.add(`${id}\0${holder}`);
    }
  }
  projectDisplaySlots(after.displaySlots, before.displaySlots);
}

type Step = (scores: Scoreboard) => unknown;
/** Runs the batches, projecting after each. Returns what BE was told and what it holds. */
function run(batches: Step[][], incremental: boolean) {
  reset();
  const scores = new Scoreboard(), deferred = new Set<string>(), watch = scores.watch();
  const out: unknown[] = [];
  let before = snapshot(scores);
  for (const batch of batches) {
    for (const step of batch) step(scores);
    fake.log.length = 0;
    if (incremental) {
      const changes = watch.take();
      if (changes) expect(project(changes, scores, deferred)).toEqual({ok: true});
    } else {
      const after = snapshot(scores);
      projectByComparison(before, after, deferred);
      before = after;
    }
    out.push({log: [...fake.log], deferred: [...deferred].sort(),
      objectives: [...fake.objectives.values()].map(objective => [objective.id, objective.displayName, [...objective.scores].map(([key, value]) => [nameOf(key), value])]),
      slots: [...fake.slots].map(([slot, objective]) => [slot, objective.id])});
  }
  return out;
}
const same = (batches: Step[][]) => {
  const out = run(batches, true);
  expect(out).toEqual(run(batches, false));
  return out as {log: string[]}[];
};
const base: Step[] = [s => s.addObjective("a"), s => s.addObjective("b", "dummy", "B"), s => s.set("x", "a", 1), s => s.set("y", "a", 2), s => s.set("x", "b", 3),
  s => s.set(LOADED, "a", 4), s => s.set(UNLOADED, "a", 5), s => s.set("Steve", "a", 6), s => s.setDisplaySlot("sidebar", "a")];

it.each<[string, Step[], string[]]>([
  ["値", [s => s.set("y", "a", 8), s => s.set("x", "a", 7), s => s.set(LOADED, "a", 9)], [`set a/<${LOADED}> 9`, "set a/x 7", "set a/y 8"]],
  ["元に戻った値", [s => s.set("x", "a", 7), s => s.set("x", "a", 1)], []],
  ["削除", [s => s.removeScore("x", "a")], ["remove a/x"]],
  ["目的を指定した reset", [s => s.reset("x", "a")], ["remove a/x"]],
  ["全目的の reset", [s => s.reset("x")], ["remove a/x", "remove b/x"]],
  ["目的の追加", [s => s.addObjective("c", "dummy", "C"), s => s.set("x", "c", 1)], ["add c C", "set c/x 1"]],
  ["目的の削除", [s => s.set("x", "a", 9), s => s.removeObjective("a")], ["drop a", "hide Sidebar"]],
  ["同じ表示名での作り直し", [s => s.removeObjective("b"), s => s.addObjective("b", "dummy", "B"), s => s.set("z", "b", 1)], ["remove b/x", "set b/z 1"]],
  ["作ってすぐ削除", [s => s.addObjective("c"), s => s.set("x", "c", 1), s => s.removeObjective("c")], []],
  ["表示枠", [s => s.setDisplaySlot("sidebar", "b"), s => s.setDisplaySlot("list", "a")], ["show Sidebar b", "show List a"]],
  ["表示枠を空にする", [s => s.setDisplaySlot("sidebar", undefined)], ["hide Sidebar"]],
])("変更だけを、全体を比べるのと同じ順に射影する: %s (#1365)", (_name, steps, log) => {
  expect(same([base, steps])[1]!.log).toEqual(log);
});

it("表示名の変更で作り直す目的には、すべてのスコアを書く (#1365)", () => {
  const {log} = same([base, [s => s.setDisplayName("a", "A"), s => s.removeScore("y", "a")]])[1]!;
  expect(log).toContain("add a A");
  const last = log.lastIndexOf("drop je2be_label_0");
  // The unloaded entity's score waits. Everything else is written again, in the order of the holders.
  expect(log.slice(last + 1)).toEqual([`set a/<${LOADED}> 4`, "set a/<Steve> 6", "set a/x 1", "remove a/y"]);
});

it("無作為な変更の列でも、全体を比べるのと同じ書き込みになる (#1365)", () => {
  let seed = 1365;
  const next = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const pick = <T,>(values: readonly T[]) => values[next(values.length)]!;
  const step = (): Step => {
    const id = pick(["a", "b", "c", "d"]), other = pick(["a", "b", "c", "d"]), holder = pick(["x", "y", "Steve", "12", LOADED, UNLOADED]), value = next(4), kind = next(20);
    if (kind < 8) return s => s.set(holder, id, value);
    if (kind < 10) return s => s.operation(holder, id, "><", "y", other);
    if (kind < 12) return s => s.removeScore(holder, id);
    if (kind === 12) return s => s.reset(holder, id);
    if (kind === 13) return s => s.reset(holder);
    if (kind < 16) { const label = pick([id, "L"]); return s => s.addObjective(id, "dummy", label); }
    if (kind === 16) return s => s.removeObjective(id);
    if (kind === 17) { const label = pick([id, "L", "M"]); return s => { if (s.objectives.has(id)) s.setDisplayName(id, label); }; }
    const slot = pick(["sidebar", "list", "below_name"]);
    return kind === 18 ? s => { if (s.objectives.has(id)) s.setDisplaySlot(slot, id); } : s => s.setDisplaySlot(slot, undefined);
  };
  for (let round = 0; round < 300; round++) same([base, ...Array.from({length: 6}, () => Array.from({length: next(8)}, step))]);
});
