import { beforeEach, expect, it, vi } from "vitest";

type Listener = (event: unknown) => void;
const fake = vi.hoisted(() => {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const signals = (phase: string) => new Proxy({}, {get: (_, name) => ({
    subscribe: (listener: (event: unknown) => void) => { listeners.set(`${phase}.${String(name)}`, [...listeners.get(`${phase}.${String(name)}`) ?? [], listener]); },
  })});
  return {listeners, later: [] as (() => void)[], afterEvents: signals("after"), beforeEvents: signals("before"), blockType: "minecraft:oak_sign"};
});
vi.mock("@minecraft/server", () => ({
  system: {currentTick: 0, run: (callback: () => void) => fake.later.push(callback)},
  world: {afterEvents: fake.afterEvents, beforeEvents: fake.beforeEvents, getDimension: () => ({getBlock: () => ({typeId: fake.blockType})})},
  EquipmentSlot: {}, GameMode: {Survival: "Survival", Adventure: "Adventure"},
}));
vi.mock("./interaction.ts", () => ({recordInteraction: vi.fn()}));
vi.mock("./item-nbt.ts", () => ({predicateComponents: () => undefined}));
vi.mock("@je2be/core/host", async original => ({...await original<typeof import("@je2be/core/host")>(),
  advancementGrants: vi.fn(() => [])}));
import { advancementGrants, signClickKey, type SignClicks } from "@je2be/core/host";
import { serializeCommandIR } from "@je2be/core";
import { registerAdvancementTriggers } from "./advancement-triggers.ts";
import type { RuntimeSession } from "./host.ts";
import { registerScoreCriteria } from "./score-criteria.ts";
import { registerSignClicks, setSignClickRegistry, SignClickRegistry } from "./sign-clicks.ts";
import { StartupQueue } from "./startup-queue.ts";

let session: RuntimeSession | undefined, queue: StartupQueue;
const recordScoreEvent = vi.fn(), queueScoreEvent = vi.fn(), halt = vi.fn(), execute = vi.fn(() => ({status: "executed", projection: {ok: true}, core: {success: true, result: 1}}));
const fire = (name: string, event: unknown) => { for (const listener of fake.listeners.get(name) as Listener[]) listener(event); };
const runLater = () => { for (const callback of fake.later.splice(0)) callback(); };
const start = () => { session = {state: {}, recordScoreEvent, queueScoreEvent, halt, execute, isConsistent: true} as unknown as RuntimeSession; queue.open(); };
const events = () => vi.mocked(advancementGrants).mock.calls.map(([, event]) => event);
const being = (id: string, typeId: string) => ({id, typeId, name: id, isValid: true, isSneaking: false, location: {x: 0, y: 0, z: 0}, dimension: {id: "minecraft:overworld"},
  getTags: () => [], getRotation: () => ({x: 0, y: 0}), getComponent: (_: string): unknown => undefined});

beforeEach(() => {
  session = undefined;
  queue = new StartupQueue();
  fake.listeners.clear();
  fake.later.length = 0;
  vi.clearAllMocks();
  registerAdvancementTriggers(() => session, queue);
  registerScoreCriteria(() => session, queue, [["minecraft:tuff_bricks", [["minecraft:tuff_bricks"]]]]);
  registerSignClicks(() => session, queue);
});

it("keeps a kill whose victim is gone when the session starts", () => {
  const player = being("Alice", "minecraft:player"), victim = being("zombie", "minecraft:zombie");
  fire("after.entityDie", {deadEntity: victim, damageSource: {damagingEntity: player}});
  Object.defineProperty(victim, "location", {get: () => { throw Error("invalid entity"); }});
  victim.isValid = false;
  start();
  expect(events()).toEqual([expect.objectContaining({trigger: "player_killed_entity", entity: expect.objectContaining({id: "zombie"})})]);
  expect(halt).not.toHaveBeenCalled();
});

it("drops an advancement event of a player who left without halting the runtime", () => {
  const player = being("Alice", "minecraft:player"), target = being("pig", "minecraft:pig");
  fire("after.itemCompleteUse", {source: player, itemStack: {typeId: "minecraft:apple", amount: 1, maxAmount: 64}});
  fire("after.playerInteractWithEntity", {player, target});
  player.isValid = false;
  start();
  expect(events()).toEqual([]);
  expect(halt).not.toHaveBeenCalled();
});

it("replays every inventory change of the startup from the inventory at the start of the session", () => {
  const stack = (typeId: string) => ({typeId, amount: 1, maxAmount: 64});
  let held = stack("minecraft:stone");
  const player = {...being("Alice", "minecraft:player"),
    getComponent: (id: string) => id === "minecraft:inventory" ? {container: {size: 1, getItem: () => held}} : undefined};
  fire("after.playerInventoryItemChange", {player, slot: 0, beforeItemStack: undefined, itemStack: held});
  runLater();
  const before = held;
  held = stack("minecraft:dirt");
  fire("after.playerInventoryItemChange", {player, slot: 0, beforeItemStack: before, itemStack: held});
  runLater();
  expect(events()).toEqual([]);
  start();
  expect(events()).toMatchObject([
    {trigger: "inventory_changed", item: {id: "minecraft:stone"}}, {trigger: "inventory_changed", item: {id: "minecraft:dirt"}},
  ]);
  fire("after.playerInventoryItemChange", {player, slot: 0, beforeItemStack: held, itemStack: held});
  runLater();
  expect(events()).toHaveLength(3);
});

it("keeps score events", () => {
  fire("after.playerLeave", {playerId: "a", playerName: "Alice"});
  expect(recordScoreEvent).not.toHaveBeenCalled();
  start();
  expect(recordScoreEvent).toHaveBeenCalledExactlyOnceWith("Alice", ["minecraft.custom:minecraft.leave_game"]);
});

it("counts a block mined with the right tool in survival mode, also during the startup (#1425)", () => {
  const mine = (id: string, tool: string | undefined, mode = "Survival") => fire("after.playerBreakBlock", {
    player: {...being("Alice", "minecraft:player"), getGameMode: () => mode}, itemStackBeforeBreak: tool && {typeId: tool},
    brokenBlockPermutation: {type: {id}, getAllStates: () => ({})}});
  const pickaxe = "minecraft:wooden_pickaxe";
  mine("minecraft:tuff_bricks", pickaxe);
  expect(queueScoreEvent).not.toHaveBeenCalled();
  start();
  mine("minecraft:tuff_bricks", pickaxe, "Adventure");
  mine("minecraft:tuff_bricks", pickaxe, "Creative");
  mine("minecraft:tuff_bricks", undefined);
  mine("minecraft:tuff", pickaxe);
  expect(queueScoreEvent.mock.calls).toEqual([["Alice", ["minecraft.mined:minecraft.tuff_bricks"]], ["Alice", ["minecraft.mined:minecraft.tuff_bricks"]]]);
});

it("cancels a click on a converted sign and runs it when the session starts", () => {
  const position = [1, 2, 3] as const;
  const ir = {source: "say clicked", context: [], command: {name: "say", nodes: []}};
  const line = {command: serializeCommandIR({grammarVersion: "26.3", textFormat: "snbt", ir})};
  const clicks: SignClicks = {id: fake.blockType, front: [line], back: [line], yaw: 0, center: [0.5, 0.5]};
  setSignClickRegistry(new SignClickRegistry([[signClickKey("minecraft:overworld", position), clicks]], [], () => {}));
  const event = {isFirstEvent: true, cancel: false, player: being("Alice", "minecraft:player"),
    block: {x: 1, y: 2, z: 3, location: {x: 1, y: 2, z: 3}, typeId: fake.blockType, permutation: {getAllStates: () => ({})}, dimension: {id: "minecraft:overworld"}}};
  fire("before.playerInteractWithBlock", event);
  expect(event.cancel).toBe(true);
  runLater();
  expect(execute).not.toHaveBeenCalled();
  start();
  expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({source: "say clicked"}), expect.objectContaining({executor: "Alice"}), undefined, {timeExpired: expect.any(Function)});
  setSignClickRegistry(undefined);
});
