import { beforeEach, expect, it, vi } from "vitest";

type FakeBlock = {typeId: string; state: string; stack?: {typeId: string; amount: number} | undefined};
type Drop = {id: string; at: number[]; stack: {typeId: string; amount: number}};
// Block writes as measured on BDS: only a changed state counts, and `destroy`, `clone` and `structure load` replace the block entity.
const fake = vi.hoisted(() => {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const signals = (phase: string) => new Proxy({}, {get: (_, name) => ({
    subscribe: (listener: (event: unknown) => void) => { listeners.set(`${phase}.${String(name)}`, [...listeners.get(`${phase}.${String(name)}`) ?? [], listener]); },
  })});
  return {
    listeners, afterEvents: signals("after"), beforeEvents: signals("before"), later: [] as (() => void)[], blocks: new Map<string, unknown>(), drops: [] as unknown[],
    structures: new Map<string, unknown[]>(), unloaded: false, nextId: 0,
  };
});
vi.mock("@minecraft/server", () => ({
  system: {currentTick: 1, run: (callback: () => void) => { fake.later.push(callback); }, runInterval: () => 0},
  world: {
    afterEvents: fake.afterEvents, beforeEvents: fake.beforeEvents, gameRules: {doTileDrops: false}, getDimension: () => dimension, getAllPlayers: () => [], getPlayers: () => [],
    structureManager: {get: (id: string) => fake.structures.has(id) ? {size: {x: fake.structures.get(id)!.length, y: 1, z: 1}} : undefined},
    getDynamicPropertyIds: () => [], getDynamicProperty: () => undefined, setDynamicProperty: () => {},
  },
  BlockPermutation: {resolve: (typeId: string, states: object) => ({typeId, state: JSON.stringify(states)})},
  BlockVolume: class { constructor(readonly from: Vector3, readonly to: Vector3) {} },
  EquipmentSlot: {}, GameMode: {}, DyeColor: {}, SignSide: {}, ItemStack: class {},
}));
import type { Block, Vector3 } from "@minecraft/server";
import { containerLockKey, nbt, serializeStorage, type RuntimeState, type SignClicks } from "@je2be/core/host";
import { blockNbt } from "./block-nbt.ts";
import { ContainerLockRegistry, setContainerLockRegistry } from "./container-locks.ts";
import { potItem } from "./decorated-pot.ts";
import { nativeCommand, writeBlock } from "./host-api.ts";
import type { RuntimeSession } from "./host.ts";
import { LoadBlockRegistry, setLoadBlockRegistry } from "./load-blocks.ts";
import { executeNative } from "./native.ts";
import { fillSavedLoot, setSavedLoot } from "./saved-loot.ts";
import { registerSignClicks, setSignClickRegistry, SignClickRegistry } from "./sign-clicks.ts";
import { StartupQueue } from "./startup-queue.ts";
import { trackBlockEvents, writingBlock } from "./written-blocks.ts";

const blocks = fake.blocks as Map<string, FakeBlock>, drops = fake.drops as Drop[];
const air: FakeBlock = {typeId: "minecraft:air", state: ""};
const set = (at: string, block: FakeBlock) => { blocks.set(at, block); };
const full = (id: string) => id.includes(":") ? id : "minecraft:" + id;
function blockAt({x, y, z}: Vector3) {
  if (fake.unloaded) return undefined;
  const at = `${x} ${y} ${z}`, block = blocks.get(at) ?? air;
  const items = {size: 27, emptySlotsCount: 27, getItem: () => undefined, setItem: () => { throw Error("written"); }};
  return {
    typeId: block.typeId, isAir: block.typeId === "minecraft:air", x, y, z, location: {x, y, z}, dimension, permutation: {
      getState: () => undefined, getAllStates: () => Object.fromEntries([...block.state.matchAll(/"(\w+)"=(\d+)/g)].map(([, name, value]) => [name, Number(value)])),
    },
    setPermutation: ({typeId, state}: FakeBlock) => set(at, {...typeId === block.typeId && block, typeId, state}), getComponent: (id: string) => block.typeId === "minecraft:barrel" && id === "minecraft:inventory" ? {container: items} : undefined,
  };
}
const dimension = {
  id: "minecraft:overworld", heightRange: {min: 0, max: 16}, isChunkLoaded: () => true, getBlock: blockAt,
  getBlocks: () => ({getBlockLocationIterator: () => []}),
  setBlockType: ({x, y, z}: Vector3) => set(`${x} ${y} ${z}`, air),
  getEntities: () => drops.map(drop => ({id: drop.id, location: {x: drop.at[0]! + 0.5, y: drop.at[1]!, z: drop.at[2]! + 0.5}, getComponent: () => ({itemStack: drop.stack}), remove: () => { drops.splice(drops.indexOf(drop), 1); }})),
  runCommand(command: string) {
    const tokens = command.split(" "), at = tokens.slice(1, 4).join(" ");
    if (tokens[0] === "structure") {
      const [x, y, z] = tokens.slice(3, 6).map(Number) as [number, number, number];
      if (!fake.unloaded) for (const [i, block] of (fake.structures.get(tokens[2]!.replaceAll('"', "")) as FakeBlock[]).entries()) set(`${x + i} ${y} ${z}`, {...block});
      return {successCount: 1};
    }
    if (tokens[0] === "clone") {
      set(tokens.slice(7, 10).join(" "), {...blocks.get(at) ?? air});
      if (tokens.includes("move")) set(at, air);
      return {successCount: 1};
    }
    const next = {typeId: full(tokens[tokens[0] === "fill" ? 7 : 4]!), state: tokens.find(token => token.startsWith("[")) ?? ""}, old = blocks.get(at) ?? air;
    const destroy = tokens.at(-1) === "destroy";
    if (destroy && old.stack) drops.push({id: `d${fake.nextId++}`, at: at.split(" ").map(Number), stack: old.stack});
    if (!destroy && next.typeId === old.typeId && next.state === old.state) return {successCount: 0};
    set(at, destroy || next.typeId !== old.typeId ? next : {...old, ...next});
    return {successCount: 1};
  },
};

const key = (x: number) => containerLockKey("minecraft:overworld", [x, 0, 0]);
const context = {executor: undefined, position: [0, 0, 0] as [number, number, number], rotation: [0, 0] as [number, number], dimension: "minecraft:overworld", anchor: "feet" as const};
const run = (command: string) => executeNative(context, {command, completion: "synchronous"});
const fire = (name: string, event: unknown) => { for (const listener of fake.listeners.get(name) ?? []) listener(event); };
const event = (name: string, x: number) => fire(`after.${name}`, {block: blockAt({x, y: 0, z: 0})});

const sign = (state = ""): FakeBlock => ({typeId: "minecraft:standing_sign", state});
const clicks: SignClicks = {id: "minecraft:standing_sign", front: [{command: "x"}], back: [{command: "x"}], yaw: 0, center: [0.5, 0.5]};
let savedClicks: Map<string, string | undefined>;
/** Whether a click on the sign at x runs the commands of the pack. */
function clicked(x: number): boolean {
  const click = {block: blockAt({x, y: 0, z: 0}), player: {location: {x, y: 0, z: 2}, isSneaking: false}, isFirstEvent: true, cancel: false};
  fire("before.playerInteractWithBlock", click);
  return click.cancel;
}
const useSigns = () => {
  savedClicks = new Map();
  setSignClickRegistry(new SignClickRegistry([[key(0), clicks]], [], (id, value) => { savedClicks.set(id, value); }));
  set("0 0 0", sign());
};

const filled: number[] = [], savedLoot: string[] = [];
const state = {
  lootTables: new Map([["p:stone", {pools: [{rolls: 1, entries: [{kind: "item", id: "minecraft:stone"}]}]}]]),
  host: {itemCommand: ({position}: {position: number[]}) => { filled.push(position[0]!); return {success: true, result: 1}; }},
} as unknown as RuntimeState;
const useLoot = () => {
  filled.length = savedLoot.length = 0;
  setSavedLoot([[key(0), "p:stone"]], [], id => { savedLoot.push(id); });
  set("0 0 0", {typeId: "minecraft:barrel", state: ""});
};
const loot = () => { fillSavedLoot(state); return [...filled]; };

beforeEach(() => {
  fake.listeners.clear();
  fake.unloaded = false;
  blocks.clear();
  fake.later.length = drops.length = 0;
  fake.structures.clear();
  fake.structures.set("t:sign", [sign()]);
  fake.structures.set("t:barrel", [{typeId: "minecraft:barrel", state: ""}]);
  setContainerLockRegistry(undefined);
  setLoadBlockRegistry(undefined);
  setSavedLoot([], [], () => {});
  registerSignClicks(() => undefined, new StartupQueue());
  trackBlockEvents();
  useSigns();
});

it("drops the clicks of a sign that another sign of the same type replaced (#1199)", () => {
  const replacements: Record<string, () => void> = {
    "setblock destroy": () => { run("setblock 0 0 0 standing_sign destroy"); },
    "fill destroy": () => { run("fill 0 0 0 0 0 0 standing_sign destroy"); },
    "air between": () => { run("setblock 0 0 0 air"); run("setblock 0 0 0 standing_sign"); },
    "clone": () => { set("5 0 0", sign()); run("clone 5 0 0 5 0 0 0 0 0"); },
    "structure load": () => { run('structure load "t:sign" 0 0 0'); },
    "structure load of the host": () => { nativeCommand("overworld", 'structure load "t:sign" 0 0 0', "synchronous"); },
    "script write between": () => { writeBlock("overworld", {x: 0, y: 0, z: 0}, {type: "minecraft:stone", states: {}}); run("setblock 0 0 0 standing_sign"); },
    "container between": () => { writingBlock("overworld", [0, 0, 0], "replace", () => set("0 0 0", {typeId: "minecraft:barrel", state: ""})); run("setblock 0 0 0 standing_sign"); },
    "player": () => { set("0 0 0", air); event("playerBreakBlock", 0); set("0 0 0", sign()); event("playerPlaceBlock", 0); },
    "explosion": () => { set("0 0 0", air); event("blockExplode", 0); run("setblock 0 0 0 standing_sign"); },
  };
  for (const [name, replace] of Object.entries(replacements)) {
    useSigns();
    expect(clicked(0), name).toBe(true);
    replace();
    expect([blocks.get("0 0 0")!.typeId, clicked(0)], name).toEqual(["minecraft:standing_sign", false]);
    expect([...savedClicks], name).toEqual([[`je2be:sign_click:${key(0)}`, "null"]]);
  }
});

it("keeps the clicks where Java keeps the sign, and copies them with clone", () => {
  for (const command of ["setblock 0 0 0 standing_sign", 'setblock 0 0 0 standing_sign ["ground_sign_direction"=4]', 'fill 0 0 0 0 0 0 standing_sign ["ground_sign_direction"=8]', "setblock 1 0 0 stone destroy"]) {
    run(command);
    expect(clicked(0), command).toBe(true);
  }
  writeBlock("overworld", {x: 0, y: 0, z: 0}, {type: "minecraft:standing_sign", states: {}});
  run("clone 0 0 0 0 0 0 3 0 0 replace move");
  set("0 0 0", sign());
  expect([clicked(0), clicked(3)]).toEqual([false, true]);
});

it("runs the side that faces the player after a command turned the sign (#1348)", () => {
  setSignClickRegistry(new SignClickRegistry([[key(0), {...clicks, back: []}]], [], () => {}));
  for (const [rotation, front] of [[8, false], [0, true], [7, false], [1, true]] as const) {
    run(`${front ? "setblock 0 0 0" : "fill 0 0 0 0 0 0"} standing_sign ["ground_sign_direction"=${rotation}]`);
    expect(clicked(0), String(rotation)).toBe(front);
  }
});

it("restores the clicks of a world over the converted ones", () => {
  setSignClickRegistry(new SignClickRegistry([[key(0), clicks]], [[key(0), "null"], [key(1), JSON.stringify(clicks)]], () => {}));
  set("1 0 0", sign());
  expect([clicked(0), clicked(1)]).toEqual([false, true]);
});

it("does not fill a container that replaced the one with the saved loot table (#1199)", () => {
  const replacements: Record<string, () => void> = {
    "setblock destroy": () => { run("setblock 0 0 0 barrel destroy"); },
    "fill of another type": () => { run("fill 0 0 0 0 0 0 dropper"); },
    "clone": () => { set("5 0 0", {typeId: "minecraft:barrel", state: ""}); run("clone 5 0 0 5 0 0 0 0 0"); },
    "structure load": () => { nativeCommand("overworld", 'structure load "t:barrel" 0 0 0', "synchronous"); },
    "queued structure load": () => { fake.unloaded = true; nativeCommand("overworld", 'structure load "t:barrel" 0 0 0', "synchronous"); fake.unloaded = false; },
    "player": () => { event("playerPlaceBlock", 0); },
  };
  for (const [name, replace] of Object.entries(replacements)) {
    useLoot();
    replace();
    expect([loot(), savedLoot], name).toEqual([[], [`je2be:saved_loot:${key(0)}`]]);
  }
  useLoot();
  run('setblock 0 0 0 barrel ["facing_direction"=2]');
  run("clone 0 0 0 0 0 0 4 0 0");
  expect(loot()).toEqual([0, 4]);
});

it("treats data on a container with a saved loot table as Java does", () => {
  const items = blockNbt(new Map()), at: [number, number, number] = [0, 0, 0];
  useLoot();
  expect((items.read("overworld", at) as {value: Map<string, unknown>}).value.has("Items")).toBe(false);
  // Java keeps the table and loses the items that a command writes beside it.
  const written = items.edit("overworld", at, root => { root.value.set("Items", nbt.list("compound", [nbt.compound({Slot: nbt.byte(0), id: nbt.string("minecraft:stone")})])); return {success: true, result: 1}; }, "snbt");
  expect([written.success, loot()]).toEqual([true, [0]]);
  useLoot();
  // `setblock` with NBT replaces everything.
  Object.assign(dimension, {getBlock: (where: Vector3) => ({...blockAt(where), matches: () => true})});
  items.place("overworld", at, {id: "minecraft:barrel", states: {}, mode: "replace", nbt: nbt.compound({Items: nbt.list("compound", [])})} as never, "snbt");
  Object.assign(dimension, {getBlock: blockAt});
  expect(loot()).toEqual([]);
});

it("reads a pot again after a LOAD structure block replaced it in the same tick (#1199)", () => {
  const pot = (stack?: FakeBlock["stack"]): FakeBlock => ({typeId: "minecraft:decorated_pot", state: "", stack});
  const read = () => { const {amount} = potItem(blockAt({x: 0, y: 1, z: 0}) as unknown as Block)!; return amount; };
  const stack = (amount: number) => ({typeId: "minecraft:brick", amount, getRawLore: () => []});
  set("0 1 0", pot(stack(1)));
  fake.structures.set("t:pot", [pot(stack(2))]);
  set("9 0 0", {typeId: "minecraft:structure_block", state: ""});
  setLoadBlockRegistry(new LoadBlockRegistry([[key(9), {name: "p:pot", offset: [-9, 1, 0], rotation: "none", mirror: "none", ignoreEntities: true, powered: false}]], [["p:pot", "t:pot"]], [], () => {}));
  expect(read()).toBe(1);
  run("setblock 9 1 0 redstone_block");
  expect(read()).toBe(2);
  writeBlock("minecraft:overworld", {x: 0, y: 1, z: 0}, {type: "minecraft:decorated_pot", states: {}});
  set("0 1 0", pot(stack(3)));
  expect(read()).toBe(3);
});

it("drops the lock of a container that a player or an explosion took", () => {
  for (const name of ["playerBreakBlock", "playerPlaceBlock", "blockExplode"]) {
    const locks = new ContainerLockRegistry([[key(0), {id: "minecraft:barrel", lock: serializeStorage(nbt.compound({}))}]], [], () => {});
    setContainerLockRegistry(locks);
    event(name, 0);
    expect(locks.size, name).toBe(0);
  }
});

it("keeps a lock that the write itself brought", () => {
  const entry = {id: "minecraft:barrel", lock: serializeStorage(nbt.compound({}))};
  const locks = new ContainerLockRegistry([[key(0), entry]], [], () => {});
  setContainerLockRegistry(locks);
  writingBlock("overworld", [0, 0, 0], "replace", () => {
    set("0 0 0", {typeId: "minecraft:hopper", state: ""});
    locks.set(key(0), {...locks.get(key(0))!, id: "minecraft:hopper"});
  });
  expect(locks.get(key(0))?.id).toBe("minecraft:hopper");
});
