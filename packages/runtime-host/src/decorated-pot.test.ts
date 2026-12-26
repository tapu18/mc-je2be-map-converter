import { beforeEach, expect, it, vi } from "vitest";

type Stack = {typeId: string; amount: number; nameTag?: string};
type Item = {id: string; stack: Stack; at: [number, number, number]};
// A world where a cloned pot drops its contents when it is broken, as measured in poc/block-nbt-keys.
const fake = vi.hoisted(() => ({
  tick: 0, tileDrops: true, cloneWorks: true, breakWorks: true, solid: false, nextId: 0,
  blocks: new Map<string, {typeId: string; stack?: unknown}>(), items: [] as unknown[], commands: [] as string[], queries: 0,
}));
vi.mock("@minecraft/server", () => ({
  system: {get currentTick() { return fake.tick; }},
  world: {
    gameRules: {get doTileDrops() { return fake.tileDrops; }}, getDimension: () => dimension,
    structureManager: {get: () => ({size: {x: 3, y: 1, z: 1}})},
  },
  BlockVolume: class { constructor(readonly from: Vector3, readonly to: Vector3) {} },
  EquipmentSlot: {}, GameMode: {}, DyeColor: {}, SignSide: {}, ItemStack: class {},
}));
import type { Block, Vector3 } from "@minecraft/server";
import { forgetPots, forgetPotsForCommand, potItem, replacingPot, watchPotsForCommand } from "./decorated-pot.ts";
import { probeHooks } from "./probe-hooks.ts";
import { blockWriteRun, trackBlockWrite } from "./written-blocks.ts";

const items = fake.items as Item[], warnings: string[] = [];
const entity = (item: Item) => ({id: item.id, location: {x: item.at[0] + 0.5, y: item.at[1] + 0.3, z: item.at[2] + 0.5}, getComponent: () => ({itemStack: {...item.stack, getRawLore: () => []}}), remove: () => { items.splice(items.indexOf(item), 1); }});
const dimension = {
  id: "minecraft:overworld", heightRange: {min: -64, max: 320},
  getBlock({x, y, z}: {x: number; y: number; z: number}) {
    if (y < -64 || y >= 320) throw Error("out of bounds");
    // Only the chunk of the pots is loaded.
    if (x < 0 || x > 15 || z < 0 || z > 15) return undefined;
    const typeId = fake.blocks.get(`${x} ${y} ${z}`)?.typeId ?? (fake.solid ? "minecraft:stone" : "minecraft:air");
    return {typeId, isAir: typeId === "minecraft:air"};
  },
  getBlocks({from, to}: {from: Vector3; to: Vector3}) {
    fake.queries++;
    const inside = [...fake.blocks].filter(([, block]) => block.typeId === "minecraft:decorated_pot").map(([key]) => key.split(" ").map(Number) as [number, number, number])
      .filter(([x, y, z]) => x >= from.x && x <= to.x && y >= from.y && y <= to.y && z >= from.z && z <= to.z);
    return {getBlockLocationIterator: () => inside.map(([x, y, z]) => ({x, y, z}))};
  },
  setBlockType({x, y, z}: {x: number; y: number; z: number}) { fake.blocks.delete(`${x} ${y} ${z}`); },
  getEntities: () => items.map(entity),
  runCommand(command: string) {
    fake.commands.push(command);
    const tokens = command.split(" ");
    if (tokens[0] === "clone") {
      if (fake.cloneWorks) fake.blocks.set(tokens.slice(7).join(" "), fake.blocks.get(tokens.slice(1, 4).join(" "))!);
      return {successCount: Number(fake.cloneWorks)};
    }
    if (!fake.breakWorks) return {successCount: 0};
    const at = tokens.slice(1, 4).join(" "), stack = fake.blocks.get(at)!.stack as Stack | undefined;
    fake.blocks.delete(at);
    const drop = (stack: Stack) => items.push({id: `i${fake.nextId++}`, stack, at: at.split(" ").map(Number) as Item["at"]});
    if (fake.tileDrops) drop({typeId: "minecraft:decorated_pot", amount: 1});
    if (stack) drop(stack);
    return {successCount: 1};
  },
};
const put = (x: number, stack?: Stack) => { fake.blocks.set(`${x} 0 1`, {typeId: "minecraft:decorated_pot", ...(stack && {stack})}); };
const pot = (x: number) => ({typeId: "minecraft:decorated_pot", x, y: 0, z: 1, location: {x, y: 0, z: 1}, dimension}) as unknown as Block;
const read = (x: number) => { const stack = potItem(pot(x)); return stack && [stack.typeId, stack.amount, ...(stack.nameTag ? [stack.nameTag] : [])]; };
const copies = () => fake.commands.splice(0).filter(command => command.startsWith("clone")).length;
const iron: Stack = {typeId: "minecraft:iron_ingot", amount: 3, nameTag: "Tablet"};

beforeEach(() => {
  Object.assign(fake, {tick: fake.tick + 1, tileDrops: true, cloneWorks: true, breakWorks: true, solid: false});
  fake.blocks.clear();
  items.length = fake.commands.length = warnings.length = 0;
  vi.spyOn(console, "warn").mockImplementation(message => { warnings.push(String(message)); });
});

it("reads the contents from a broken copy and leaves only the pots behind (#1033)", () => {
  items.push({id: "other", stack: {typeId: "minecraft:apple", amount: 1}, at: [8, 318, 8]});
  put(1); put(2, iron); put(3, {typeId: "minecraft:decorated_pot", amount: 1, nameTag: "Pot"});
  for (const tileDrops of [true, false]) {
    fake.tileDrops = tileDrops;
    fake.tick++;
    expect([read(1), read(2), read(3)]).toEqual([undefined, ["minecraft:iron_ingot", 3, "Tablet"], ["minecraft:decorated_pot", 1, "Pot"]]);
  }
  expect(items.map(item => item.id)).toEqual(["other"]);
  expect([...fake.blocks.keys()]).toEqual(["1 0 1", "2 0 1", "3 0 1"]);
});

it("copies a pot once per tick until a command may have replaced it", () => {
  put(1); put(2, iron);
  for (let i = 0; i < 3; i++) { read(1); read(2); }
  expect(copies()).toBe(2);
  for (const command of ["setblock 5 0 1 air", "say setblock 2 0 1 air"]) forgetPotsForCommand("overworld", [0, 0, 0], command);
  forgetPotsForCommand("nether", [0, 0, 0], "setblock 2 0 1 air");
  read(2);
  expect(copies()).toBe(0);
  put(2, {...iron, amount: 5});
  forgetPotsForCommand("overworld", [2, 0, 1], "setblock ~ ~ ~ decorated_pot");
  expect([read(2), read(1), copies()]).toEqual([["minecraft:iron_ingot", 5, "Tablet"], undefined, 1]);
  forgetPots();
  read(1);
  fake.tick++;
  read(1);
  expect(copies()).toBe(2);
});

it("copies only to air that touches nothing but air", () => {
  put(1, iron);
  for (let y = 319; y > 250; y--) for (const at of ["8 8", "3 3", "12 3", "3 12"]) fake.blocks.set(`${at.replace(" ", ` ${y} `)}`, {typeId: "minecraft:stone"});
  read(1);
  expect(fake.commands[0]).toBe("clone 1 0 1 1 0 1 8 249 8");
  // An observer next to the place used last would see the copy.
  fake.blocks.set("9 249 8", {typeId: "minecraft:observer"});
  fake.commands.length = 0;
  fake.tick++;
  expect(read(1)).toEqual(["minecraft:iron_ingot", 3, "Tablet"]);
  expect(fake.commands[0]).toBe("clone 1 0 1 1 0 1 8 248 8");
});

it("fails and reports once when the pot cannot be copied or broken", () => {
  put(4, iron);
  fake.solid = true;
  expect(() => read(4)).toThrow("no empty loaded place in the chunk");
  expect(() => read(4)).toThrow("no empty loaded place in the chunk");
  expect(fake.commands).toEqual([]);
  expect(warnings).toEqual(["[je2be] decorated pot at overworld 4 0 1: cannot read the item: no empty loaded place in the chunk to copy the pot to"]);
  fake.solid = fake.cloneWorks = false;
  expect(() => read(4)).toThrow("did not copy");
  fake.cloneWorks = true;
  fake.breakWorks = false;
  expect(() => read(4)).toThrow("did not break");
  expect([...fake.blocks.keys()]).toEqual(["4 0 1"]);
  fake.breakWorks = true;
  expect(read(4)).toEqual(["minecraft:iron_ingot", 3, "Tablet"]);
});

/** Replace the pots as Bedrock does: each drops its item in its own block. */
function replace(xs: number[], typeId: string) {
  for (const x of xs) {
    const stack = fake.blocks.get(`${x} 0 1`)?.stack as Stack | undefined;
    fake.blocks.set(`${x} 0 1`, {typeId});
    if (stack) items.push({id: `pot${x}`, stack, at: [x, 0, 1]});
  }
}

it("removes only what the replaced pots drop (#1167)", () => {
  put(1, iron); put(2, iron); put(3);
  items.push({id: "lying", stack: iron, at: [1, 0, 1]});
  const settle = watchPotsForCommand("overworld", [0, 0, 0], "fill 0 0 0 2 2 2 air")!;
  replace([1, 2], "minecraft:air");
  items.push({id: "neighbor", stack: iron, at: [2, 1, 1]});
  settle();
  expect(items.map(item => item.id)).toEqual(["lying", "neighbor"]);
});

it("leaves the drops of destroy mode and writes without a pot", () => {
  put(1, iron);
  for (const command of ["setblock 1 0 1 air destroy", "fill 0 0 0 2 2 2 air destroy", "setblock 4 0 1 air", "setblock 99 0 1 air", "fill 4 0 1 9 0 1 air", "say 1 0 1"]) {
    expect(watchPotsForCommand("overworld", undefined, command), command).toBeUndefined();
  }
  replacingPot("overworld", [1, 0, 1], "destroy", () => replace([1], "minecraft:air"));
  expect(items.map(item => item.id)).toEqual(["pot1"]);
  put(2, iron);
  expect(() => replacingPot("overworld", [2, 0, 1], "replace", () => { replace([2], "minecraft:chest"); throw Error("late"); })).toThrow("late");
  expect(items.map(item => item.id)).toEqual(["pot1"]);
});

it("keeps the drop where a template has no block entity, as Java does", () => {
  const types = ["minecraft:air", "minecraft:decorated_pot", "minecraft:lit_blast_furnace"];
  types.forEach((_, x) => put(x, iron));
  const settle = watchPotsForCommand("overworld", [0, 0, 1], 'execute positioned ~ ~ ~ run structure load "a:b" ~ ~ ~')!;
  types.forEach((type, x) => replace([x], type));
  settle();
  expect(items.map(item => item.id)).toEqual(["pot0"]);
});

/** The lines of a run, each with what the test world does for it. Returns the queries for pots. */
function writeRun(...lines: [command: string, effect: () => void][]): number {
  fake.queries = 0;
  blockWriteRun(true);
  for (const [command, effect] of lines) {
    const settle = trackBlockWrite("overworld", [0, 0, 0], command);
    effect();
    settle!(true);
  }
  blockWriteRun(false);
  return fake.queries;
}
const nothing = () => {};

it("asks once for pots while a run writes where none are (#1692)", () => {
  put(20, iron);
  expect(writeRun(["fill 0 0 1 3 0 1 air", nothing], ["clone 0 0 1 3 0 1 4 0 1", nothing], ["setblock 9 0 1 stone", nothing], ["fill 0 0 1 15 0 1 air", nothing])).toBe(1);
  expect(writeRun(["setblock 9 0 1 stone", nothing])).toBe(1);
});

it("still removes what a pot drops that a run itself placed, copied or moved", () => {
  put(20, iron);
  const place = (x: number) => () => put(x, iron), over = (x: number) => () => replace([x], "minecraft:stone");
  writeRun(["fill 0 0 1 9 0 1 air", nothing], ["setblock 2 0 1 decorated_pot", place(2)], ["setblock 2 0 1 stone", over(2)],
    ["clone 20 0 1 20 0 1 4 0 1", place(4)], ["clone 4 0 1 4 0 1 6 0 1 replace move", () => { put(6, iron); fake.blocks.delete("4 0 1"); }], ["fill 5 0 1 7 0 1 stone", over(6)]);
  expect(items).toEqual([]);
  // Without the pack the test world drops them.
  put(2, iron);
  replace([2], "minecraft:stone");
  expect(items).toHaveLength(1);
});

it("compares what a run keeps with the world in the check of reused values (#1517)", () => {
  const seen: unknown[] = [];
  probeHooks.reuse = {started: () => {}, ran: () => {}, hit: (kind, what, kept, again) => { seen.push([kind, what, kept, again()]); }};
  try {
    writeRun(["fill 0 0 1 3 0 1 air", nothing], ["setblock 2 0 1 stone", () => put(2, iron)], ["setblock 2 0 1 stone", nothing]);
  } finally { delete probeHooks.reuse; }
  // The test world puts a pot where no line did.
  expect(seen).toEqual([["no pots", "overworld 2 0 1 2 0 1", true, true], ["no pots", "overworld 2 0 1 2 0 1", true, false]]);
});
