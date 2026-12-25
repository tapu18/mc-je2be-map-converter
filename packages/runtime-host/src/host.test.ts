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
const fake = vi.hoisted(() => ({entities: new Map<string, unknown>(), players: [] as unknown[], getDimension: vi.fn((id: string): unknown => { throw Error(`Dimension '${id}' is invalid`); }), objectives: new Map<string, unknown>()}));
vi.mock("@minecraft/server", () => ({
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"},
  ScoreboardIdentityType: {FakePlayer: "FakePlayer", Entity: "Entity", Player: "Player"},
  BlockPermutation: {}, GameMode: {},
  world: {
    getTimeOfDay: () => 13000, getDay: () => 5,
    getDefaultSpawnLocation: () => ({x: 0, y: 0, z: 0}),
    getDimension: fake.getDimension,
    getPlayers: () => fake.players,
    getEntity: (id: string) => fake.entities.get(id),
    scoreboard: { getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined,getObjective: (id: string) => fake.objectives.get(id)},
  },
}));
import { orderQueuedChains, RuntimeSession } from "./host.ts";
import { executeNative } from "./native.ts";
import { scoreBlindNative } from "./session.ts";
import { RuntimeState } from "../../core/src/runtime/command.ts";
import { defaultExecutionContext, executeCommand, toCommandIR, type CommandIR } from "@je2be/core";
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
  // unsupportedLine and functionFailure are the session's per-line failure reports, not capabilities.
  const members = Object.keys(session.state.host!).filter(key => key !== "unsupportedLine" && key !== "functionFailure").sort();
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

it("tick の中では、BE を読んだ後はスコアを変えうる操作があるまで同期で BE を読み直さない (#770)", () => {
  const {objective, state, session} = setup();
  session.beginTick();
  session.syncScores();
  // Inside a tick nothing but the session changes BE. This write stands for a change the session did not account for.
  objective.setScore("a", 5);
  session.syncScores();
  expect(state.scores.get("a", "held")).toBeUndefined();
  // Score-blind host operations keep the observation; a kill can remove score holders.
  state.host!.readBlock("minecraft:overworld", [0, 0, 0]);
  session.syncScores();
  expect(state.scores.get("a", "held")).toBeUndefined();
  state.host!.killEntity!("-8589934591");
  session.syncScores();
  expect(state.scores.get("a", "held")).toBe(5);
  objective.setScore("a", 6);
  session.endTick();
  // Outside a tick every sync reads BE.
  session.syncScores();
  expect(state.scores.get("a", "held")).toBe(6);
  objective.setScore("a", 7);
  session.syncScores();
  expect(state.scores.get("a", "held")).toBe(7);
});

it.each([["daytime", 13000], ["day", 5]])("time query %s の後の同期は BE のスコアを読み直さない (#836)", (option, result) => {
  const {objective, state, session} = setup();
  session.beginTick();
  session.syncScores();
  // Stands for a change the session did not account for; only a sync that reads BE again would see it.
  objective.setScore("a", 5);
  const source = `time query ${option}`;
  const ir = toCommandIR(source, [
    {kind: "literal", name: "time", start: 0, end: 4},
    {kind: "literal", name: "query", start: 5, end: 10},
    {kind: "literal", name: option, start: 11, end: source.length},
  ]);
  expect(executeCommand(state, ir)).toEqual({success: true, result});
  session.syncScores();
  expect(state.scores.get("a", "held")).toBeUndefined();
});

it("スコアを変えない BE コマンドだけを score-blind とみなす (#770)", () => {
  for (const command of ["setblock 1 2 3 stone", "execute as @a at @s run particle minecraft:heart ~ ~ ~", "tag @e[scores={x=1}] add y", "tellraw @a {\"rawtext\":[]}",
    "execute if block 1 2 3 stone", "execute as @a",
    "execute if block 1 2 3 stone run gamerule commandblockoutput"]) {
    expect(scoreBlindNative(command), command).toBe(true);
  }
  for (const command of ["scoreboard players set a x 1", "execute store result score a x run setblock 1 2 3 stone", "execute as @a run execute as @s run kill @s", "function foo", "kill @e", "summon pig", "gamerule commandblockoutput false"]) {
    expect(scoreBlindNative(command), command).toBe(false);
  }
});

it("実行位置によらない recipe は、人数を返すよう execute で包まない (#1043)", () => {
  setup();
  const runCommand = vi.fn(() => ({successCount: 2}));
  // Asked for once, and then kept.
  fake.getDimension.mockReturnValueOnce({runCommand} as never);
  const sent = (command: string) => {
    runCommand.mockClear();
    expect(executeNative(defaultExecutionContext(), {command, completion: "synchronous"})).toEqual({success: true, result: 2});
    return (runCommand.mock.calls as unknown as string[][])[0]![0];
  };
  for (const command of ["recipe give @a demo:x", "recipe take @a[tag=a] *", "recipe give P1 minecraft:stick"]) expect(sent(command)).toBe(command);
  for (const command of ["recipe give @s demo:x", "recipe give @a[r=3] demo:x", "recipe give @a[tag=a,c=1] demo:x"]) expect(sent(command)).toMatch(/^execute in overworld .* run recipe give/);
});

it("BE にないディメンションは、Script API に ID を渡さず、例外にせず失敗を返す (#656)", () => {
  const {session} = setup();
  fake.getDimension.mockClear();
  const ir: CommandIR = {source: "execute in demo:room run say", context: [{kind: "in", nodes: [
    {kind: "argument", name: "dimension", start: 11, end: 20, value: {kind: "resource", id: "demo:room", tag: false}},
  ]}], command: {name: "say", nodes: []}} as unknown as CommandIR;
  const failure = {success: false, error: "unsupported dimension: demo:room"};
  expect(executeCommand(session.state, ir)).toEqual(failure);
  const context = {...defaultExecutionContext(), dimension: "demo:room"};
  for (const command of ["say x", "setblock 0 0 0 stone", "kill @e"]) {
    expect(executeNative(context, {command, completion: "synchronous"}), command).toEqual(failure);
  }
  expect(fake.getDimension).not.toHaveBeenCalled();
  // Host operations that receive a context directly turn the API's error into a result.
  const host = session.state.host!;
  expect(host.summonMarker!("demo:room", [0, 0, 0], {} as never)).toMatchObject({success: false});
  expect(host.placeLectern!("demo:room", [0, 0, 0], {} as never, false)).toMatchObject({success: false});
  expect(host.readBlock("demo:room", [0, 0, 0])).toBeUndefined();
  expect(host.isLoaded!("demo:room", [0, 0, 0])).toBe(false);
});
