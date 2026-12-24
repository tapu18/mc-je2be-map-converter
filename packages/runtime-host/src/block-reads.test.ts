import { beforeEach, expect, it, vi } from "vitest";

type Stack = {typeId: string; amount: number};
// Chests by "dimension x y z", with the number of slot reads and block lookups.
const fake = vi.hoisted(() => ({
  chests: new Map<string, ({typeId: string; amount: number} | undefined)[]>(), slots: 0, blocks: 0, command: (_command: string): void => {},
}));
vi.mock("@minecraft/server", () => {
  const dimension = (id: string) => ({
    id: "minecraft:" + id,
    getBlock({x, y, z}: {x: number; y: number; z: number}) {
      fake.blocks++;
      const items = fake.chests.get(`${id} ${x} ${y} ${z}`);
      const container = items && {size: 27, getItem: (slot: number) => { fake.slots++; return items[slot] && stack(items[slot]); }, setItem: (slot: number, item: Stack | undefined) => { items[slot] = item && {typeId: item.typeId, amount: item.amount}; }};
      return {
        typeId: items ? "minecraft:chest" : "minecraft:stone", x, y, z, location: {x, y, z}, dimension: dimension(id), isWaterlogged: false,
        permutation: {getAllStates: () => ({}), getState: () => undefined}, getComponent: (name: string) => name === "minecraft:inventory" && container ? {container} : undefined,
      };
    },
    getEntities: () => [],
    runCommand(command: string) { fake.command(command); return {successCount: 1}; },
  });
  const stack = (item: Stack): object => ({
    ...item, isStackable: true, maxAmount: 64, nameTag: undefined, getRawLore: () => [], setLore: () => {}, getComponent: () => undefined, clone() { return stack(item); },
  });
  return {
    DisplaySlotId: {}, ScoreboardIdentityType: {}, BlockPermutation: {}, GameMode: {}, EquipmentSlot: {}, DyeColor: {}, SignSide: {}, ItemStack: class {},
    system: {currentTick: 1, run: () => {}},
    world: {
      getDimension: dimension, getPlayers: () => [], getAllPlayers: () => [], getEntity: () => undefined, structureManager: {get: () => undefined},
      scoreboard: {getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, getObjective: () => undefined},
    },
  };
});
import { nbt, type NbtCompound, type Position } from "@je2be/core/host";
import { RuntimeSession } from "./host.ts";
import { blockBlindNative } from "./session.ts";

const at: Position = [1, 2, 3], overworld = "minecraft:overworld";
const put = (key: string, amount: number) => { fake.chests.set(key, [{typeId: "minecraft:stick", amount}]); };
const setup = () => {
  const session = new RuntimeSession(undefined, undefined, {blockStates: {"minecraft:chest": [[{}, "minecraft:chest", {}]]}});
  const host = session.state.host!;
  const read = (position = at, dimension = overworld, shared = false) => host.readBlockNbt!(dimension, position, shared) as NbtCompound;
  const items = (root: NbtCompound) => root.value.get("Items")!.value as NbtCompound[];
  const count = (...args: Parameters<typeof read>) => items(read(...args))[0]!.value.get("count")!.value;
  /** The slots that `run` read from Bedrock. */
  const slots = (run: () => unknown) => { const before = fake.slots; run(); return fake.slots - before; };
  const native = (command: string) => session.rewriteHost.runCommand(command, {position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: overworld});
  return {session, host, read, items, count, slots, native};
};
beforeEach(() => { fake.chests.clear(); fake.command = () => {}; put("overworld 1 2 3", 1); });

it("reads a container from Bedrock once in a tick, and every time outside a tick (#1320)", () => {
  const {session, read, slots} = setup();
  expect([slots(read), slots(read)]).toEqual([27, 27]);
  for (let tick = 0; tick < 2; tick++) {
    session.beginTick();
    expect([slots(read), slots(read), slots(() => read(at, "overworld", true))]).toEqual([27, 0, 0]);
    session.endTick();
  }
  expect(slots(read)).toBe(27);
});

it("keeps positions and dimensions apart", () => {
  const {session, count} = setup();
  put("overworld 1 2 4", 2); put("nether 1 2 3", 3); put("overworld 12 3 0", 4); put("overworld 1 23 0", 5);
  session.beginTick();
  for (let i = 0; i < 2; i++) {
    expect([count(), count([1, 2, 4]), count(at, "minecraft:the_nether"), count([12, 3, 0]), count([1, 23, 0])]).toEqual([1, 2, 3, 4, 5]);
  }
});

it("does not pass a caller's change of the result to the next read", () => {
  const {session, read, items, count} = setup();
  session.beginTick();
  for (let i = 0; i < 2; i++) {
    const root = read();
    items(root)[0]!.value.set("count", nbt.int(9));
    items(root).push(nbt.compound({}));
    root.value.delete("x");
    expect([count(), items(read()).length, read().value.has("x")]).toEqual([1, 1, true]);
  }
});

it("reads again after an edit of the container, and keeps the other ones", () => {
  const {session, host, count, slots} = setup();
  put("overworld 1 2 4", 2);
  session.beginTick();
  expect([count(), count([1, 2, 4])]).toEqual([1, 2]);
  const edited = host.editBlockNbt!("overworld", at, root => {
    (root.value.get("Items")!.value as NbtCompound[])[0]!.value.set("count", nbt.int(5));
    return {success: true, result: 1};
  }, "snbt");
  expect(edited.success).toBe(true);
  expect([count(), slots(() => count([1, 2, 4]))]).toEqual([5, 0]);
});

it("reads again after a command that may change blocks, and between the commands inside it", () => {
  const {session, count, slots, native} = setup();
  session.beginTick();
  count();
  native("say hello");
  expect(slots(count)).toBe(0);
  const seen: unknown[] = [];
  fake.command = () => {
    for (const amount of [6, 7]) { put("overworld 1 2 3", amount); seen.push(count()); }
    put("overworld 1 2 3", 8);
  };
  native("function test");
  expect([...seen, count()]).toEqual([6, 7, 8]);
});

it("looks a block up once in a tick for its states", () => {
  const {session, host, native} = setup();
  const lookups = () => { const before = fake.blocks; const found = host.readBlockCandidates!(overworld, at); expect(found).toMatchObject([{id: "minecraft:chest"}]); return fake.blocks - before; };
  expect([lookups(), lookups()]).toEqual([1, 1]);
  session.beginTick();
  expect([lookups(), lookups()]).toEqual([1, 0]);
  native("setblock 9 9 9 stone");
  expect([lookups(), lookups()]).toEqual([1, 0]);
});

it("knows the commands that change no block", () => {
  expect(["say setblock", "execute as @a run title @s title x", "execute if block 0 0 0 stone", "gamerule commandblockoutput"].map(blockBlindNative)).toEqual([true, true, true, true]);
  expect(["setblock 0 0 0 stone", "execute as @a run function x", "give @a stick", "gamerule doTileDrops false", "replaceitem block 0 0 0 slot.container 0 stick"].map(blockBlindNative)).toEqual([false, false, false, false, false]);
});
