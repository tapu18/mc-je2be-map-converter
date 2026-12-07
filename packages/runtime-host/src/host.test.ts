import { beforeEach, expect, it, vi } from "vitest";

type FakeEntity = { id: string; typeId: string; name?: string; isValid: boolean };
type Identity = { type: string; displayName: string; entity?: FakeEntity; getEntity(): FakeEntity | undefined };
/** BE scores keyed by fake-player name or by entity object; an invalid entity is an unloaded or offline identity. */
class Objective {
  readonly scores = new Map<string | FakeEntity, number>();
  constructor(readonly id: string) {}
  private key(participant: string | FakeEntity | Identity) {
    if (typeof participant === "string") return participant;
    if ("type" in participant) return participant.entity ?? participant.displayName;
    return participant;
  }
  hasParticipant(participant: string | FakeEntity) { return this.scores.has(this.key(participant)); }
  removeParticipant(participant: string | FakeEntity) { return this.scores.delete(this.key(participant)); }
  setScore(participant: string | FakeEntity, value: number) { this.scores.set(this.key(participant), value); }
  getScore(participant: Identity) { return this.scores.get(this.key(participant)); }
  getParticipants(): Identity[] {
    return [...this.scores.keys()].map(key => typeof key === "string"
      ? {type: "FakePlayer", displayName: key, getEntity: () => undefined}
      : {type: key.typeId === "minecraft:player" ? "Player" : "Entity", displayName: key.name ?? key.typeId, entity: key,
        getEntity: () => { if (!key.isValid) throw Error("Failed to call function 'getEntity'"); return key; }});
  }
}
const fake = vi.hoisted(() => ({entities: new Map<string, unknown>(), players: [] as unknown[], objectives: new Map<string, unknown>()}));
vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  BlockPermutation: {}, GameMode: {},
  world: {
    getPlayers: () => fake.players,
    getEntity: (id: string) => fake.entities.get(id),
    scoreboard: { getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined,getObjective: (id: string) => fake.objectives.get(id)},
  },
}));
import { orderQueuedChains, RuntimeSession } from "./host.ts";
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { bundledHostMembers } from "@je2be/core/host";

beforeEach(() => { fake.entities.clear(); fake.players.length = 0; fake.objectives.clear(); });
const setup = () => {
  const objective = new Objective("held");
  fake.objectives.set("held", objective);
  const state = new RuntimeState();
  state.scores.addObjective("held");
  return {objective, state, session: new RuntimeSession(state)};
};

it("静的判定のホスト能力（bundledHostMembers）が実際のホストのメンバーと一致する (#624)", () => {
  const {session} = setup();
  // unsupportedLine is the session's per-line failure report, not a capability.
  const members = Object.keys(session.state.host!).filter(key => key !== "unsupportedLine").sort();
  expect(members).toEqual([...bundledHostMembers].sort());
});

it("起動時に未読み込みだったエンティティは、読み込まれたときにランタイムの値を BE へ書く", () => {
  const {objective, state, session} = setup();
  const stand: FakeEntity = {id: "-8589934591", typeId: "minecraft:armor_stand", isValid: false};
  objective.setScore(stand, 7);  // BE saved an older value
  state.scores.set(stand.id, "held", 9);
  session.syncScores();
  expect(state.scores.get(stand.id, "held")).toBe(9);
  stand.isValid = true; fake.entities.set(stand.id, stand);
  session.syncScores();
  expect(objective.scores.get(stand)).toBe(9);
  expect(state.scores.get(stand.id, "held")).toBe(9);
});

it("退出・再参加したプレイヤーの値はランタイムを正本として偽プレイヤーと本人へ書き直す", () => {
  const {objective, state, session} = setup();
  const steve: FakeEntity = {id: "-4294967295", typeId: "minecraft:player", name: "Steve", isValid: true};
  fake.players.push(steve);
  state.scores.set("Steve", "held", 7);
  session.syncScores();
  expect(objective.scores.get(steve)).toBe(7);
  steve.isValid = false; fake.players.length = 0;
  // Inside a custom command nothing can be written; the leaving player keeps the runtime value.
  session.syncScores(false);
  expect(state.scores.get("Steve", "held")).toBe(7);
  session.syncScores();
  expect(objective.scores.get("Steve")).toBe(7);
  objective.setScore("Steve", 10);  // a native command writes the name while offline
  session.syncScores();
  expect(state.scores.get("Steve", "held")).toBe(10);
  const again: FakeEntity = {id: "-4294967294", typeId: "minecraft:player", name: "Steve", isValid: true};
  objective.setScore(again, 3);  // a stale value on the rejoining player's identity
  fake.players.push(again);
  session.syncScores();
  expect(state.scores.get("Steve", "held")).toBe(10);
  expect(objective.scores.get(again)).toBe(10);
  expect(objective.hasParticipant("Steve")).toBe(false);
});

it("runs queued chains of one input together at the first launch, in Java's rank (#722)", () => {
  const ran: string[] = [];
  const entry = (name: string, order?: { input: string; rank: number }) => ({ run: () => { ran.push(name); }, ...(order ? { order } : {}) });
  const a = "minecraft:overworld 1,2,3", b = "minecraft:overworld 9,2,3";
  for (const run of orderQueuedChains([
    entry("free"), entry("a-clues", { input: a, rank: 4 }), entry("b-2", { input: b, rank: 2 }), entry("a-book", { input: a, rank: 2 }),
    entry("tail"), entry("b-0", { input: b, rank: 0 }), entry("a-sign", { input: a, rank: 3 }),
  ])) run();
  expect(ran).toEqual(["free", "a-book", "a-sign", "a-clues", "b-0", "b-2", "tail"]);
});
