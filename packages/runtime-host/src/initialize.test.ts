import { beforeEach, describe, expect, it, vi } from "vitest";
import { scoreboardView } from "@je2be/core/host";

const fake = vi.hoisted(() => ({
  properties: new Map<string, unknown>(),
  setScore: vi.fn(),
  addObjective: vi.fn(),
  getObjective: vi.fn(),
  restore: vi.fn(),
  loadedAreas: new Set<string>(),
  createArea: vi.fn(async (id: string) => { fake.loadedAreas.add(id); }),
  waitTicks: vi.fn(),
}));
vi.mock("@minecraft/server", () => ({
  system: {waitTicks: fake.waitTicks},
  DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"}, world: {
  getDynamicProperty: (key: string) => fake.properties.get(key),
  setDynamicProperty: (key: string, value: unknown) => fake.properties.set(key, value),
  scoreboard: { getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, setObjectiveAtDisplaySlot: () => undefined, getObjective: fake.getObjective, addObjective: fake.addObjective },
  tickingAreaManager: {hasTickingArea: (id: string) => fake.loadedAreas.has(id)},
  getDimension: (id: string) => id,
  getPlayers: () => [],
  getEntity: () => undefined,
} }));
vi.mock("./ticking-area.ts", () => ({ loadTickingArea: fake.createArea }));
vi.mock("./restore.ts", () => ({ restoreEntities: fake.restore }));
import { serializeStorage } from "../../core/src/command/ir-codec.ts";
import { initialize, INIT_PROPERTY } from "./initialize.ts";

beforeEach(() => {
  fake.properties.clear();
  fake.loadedAreas.clear();
  vi.clearAllMocks();
  fake.getObjective.mockReturnValue(undefined);
  fake.addObjective.mockReturnValue({ setScore: fake.setScore });
  fake.restore.mockResolvedValue({failures: 0, pending: 0, missing: 0, loaded: 0, elapsedMs: 0});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("initialize", () => {
  it("スコアとエンティティを復元し、完了後は再実行しない", async () => {
    await initialize([["points", [["#player", -3]]]], []);
    expect(fake.addObjective).toHaveBeenCalledWith("points", "points");
    expect(fake.setScore).toHaveBeenCalledWith("#player", -3);
    expect(fake.restore).toHaveBeenCalledWith([]);
    expect(fake.properties.get(INIT_PROPERTY)).toBe(true);
    await initialize([["points", [["#player", -3]]]], []);
    expect(fake.restore).toHaveBeenCalledTimes(1);
  });
  it("初期 storage を取り込み、次回は確定した値を使う", async () => {
    const value = {type: "compound" as const, value: new Map([["name", {type: "string" as const, value: "initial"}]])};
    const first = await initialize([["points", [["alice", 3]]]], [], [{id: "test:data", chunks: [serializeStorage(value)]}]);
    expect(first.storage.get("test:data")).toEqual(value);
    const restored = await initialize([["points", [["alice", 99]]]], [], []);
    expect(restored.scores.get("alice", "points")).toBe(3);
    expect(restored.storage.get("test:data")).toEqual(value);
  });
  it("途中で失敗した場合は既存のスコアを再設定せず再開する", async () => {
    fake.restore.mockResolvedValueOnce({failures: 0, pending: 1, missing: 3, loaded: 0, elapsedMs: 0});
    const state = await initialize([["points", [["#player", 1]]]], []);
    expect(state.scores.get("#player", "points")).toBe(1);
    expect(fake.properties.get(INIT_PROPERTY)).toBeUndefined();
    const starting = "starting without 3 of 0 entities: 1 areas did not load";
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(starting));
    vi.mocked(console.warn).mockClear();
    await initialize([["points", [["#player", 1]]]], []);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("starting without"));
    expect(fake.setScore).toHaveBeenCalledTimes(2);
    expect(fake.properties.get(INIT_PROPERTY)).toBe(true);
  });
});

it("initializes display metadata with score and trigger state, then restores committed metadata (#386)", async () => {
  fake.addObjective.mockImplementationOnce((_id, displayName) => {
    const objective = {displayName, setScore: fake.setScore};
    fake.getObjective.mockReturnValue(objective);
    return objective;
  });
  const state = await initialize([["shown", [["Alice", 23]], "trigger", ["Alice"],
    {displayName: "Initial", slots: ["sidebar"], playerNames: [["Alice", "Alias"]]}]], []);
  expect(fake.addObjective).toHaveBeenCalledWith("shown", "Initial");
  expect(state.scores.displayNames.get("shown")).toBe("Initial");
  expect(state.scores.displaySlots.get("sidebar")).toBe("shown");
  expect(state.scores.playerNames.get("shown")?.get("Alice")).toBe("Alias");
  expect(scoreboardView((await initialize([], [])).scores)).toEqual(scoreboardView(state.scores));
});

it("waits for entity restoration and recreates only missing saved areas at world load", async () => {
  const areas = [{dimension: "nether", min: {x: -2, z: 3}, max: {x: -1, z: 4}}];
  fake.restore.mockResolvedValueOnce({failures: 0, pending: 1, missing: 3, loaded: 0, elapsedMs: 0});
  await initialize([], [], [], areas);
  expect(fake.createArea).not.toHaveBeenCalled();

  await initialize([], [], [], areas);
  expect(fake.waitTicks).toHaveBeenCalledWith(1);
  expect(fake.createArea).toHaveBeenCalledExactlyOnceWith("je2be_saved_forceload_0", {
    dimension: "nether", from: {x: -32, y: 0, z: 48}, to: {x: -16, y: 0, z: 64},
  });
  await initialize([], [], [], areas);
  expect(fake.createArea).toHaveBeenCalledTimes(1);

  fake.loadedAreas.clear(); // BDS drops transient Script API areas on restart.
  await initialize([], [], [], areas);
  expect(fake.createArea).toHaveBeenCalledTimes(2);
  expect(fake.restore).toHaveBeenCalledTimes(2);
});
