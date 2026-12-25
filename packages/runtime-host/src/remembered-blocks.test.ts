import { beforeEach, expect, it, vi } from "vitest";

type State = {id: string; states: Record<string, unknown>};
const fake = vi.hoisted(() => ({blocks: new Map<string, unknown>(), commands: [] as string[]}));
vi.mock("@minecraft/server", () => ({
  system: {currentTick: 1, run: () => {}, runInterval: () => 0},
  world: {getDimension: () => dimension, afterEvents: {}, beforeEvents: {}, getDynamicPropertyIds: () => []},
  BlockVolume: class { constructor(readonly from: Vector3, readonly to: Vector3) {} },
  BlockPermutation: {}, EquipmentSlot: {}, GameMode: {}, DyeColor: {}, SignSide: {}, ItemStack: class {},
}));
vi.mock("./host-api.ts", () => ({nativeCommand: (_: string, command: string) => ({ok: true, value: {status: "known", successCount: runBedrock(command)}})}));
import { containerLockKey, type Block, type BlockValue, type Position } from "@je2be/core/host";
import type { Vector3 } from "@minecraft/server";
import { forgetFacing, mixesSharedIds, rememberStructure, RememberedBlockRegistry, setRememberedBlocks, watchRemembered, withRememberedFacing, writeSelected, type RememberedWrite } from "./remembered-blocks.ts";

const button = "minecraft:stone_button", blocks = fake.blocks as Map<string, State>;
const air: State = {id: "minecraft:air", states: {}}, floor: State = {id: button, states: {facing_direction: 1}};
const get = (at: string) => blocks.get(at) ?? air;
/** Bedrock takes granite for stone (#1477). */
const taken = (id: string, actual: string) => id === actual || id === "minecraft:stone" && actual === "minecraft:granite";
const text = ({x, y, z}: Vector3) => `${x} ${y} ${z}`;
/** `never`: no block was ever placed in the section. `wet`: it has held a waterlogged block. As BDS answers (#1477). */
let section: "never" | "wet" | undefined;
const blockAt = (at: Vector3) => ({
  typeId: get(text(at)).id,
  matches: (id: string, states: Record<string, unknown> = {}) => taken(id, get(text(at)).id) && Object.entries(states).every(([key, value]) => get(text(at)).states[key] === value),
  permutation: {type: {id: get(text(at)).id}, getAllStates: () => get(text(at)).states},
});
const dimension = {
  id: "minecraft:overworld", heightRange: {min: 0, max: 16}, isChunkLoaded: () => true, getBlock: blockAt,
  getBlocks: ({from, to}: {from: Vector3; to: Vector3}, {includeTypes}: {includeTypes?: string[]}) => ({*getBlockLocationIterator() {
    if (section === "never") return;
    for (let x = from.x; x <= to.x; x++) for (let y = from.y; y <= to.y; y++) for (let z = from.z; z <= to.z; z++) {
      if (!includeTypes || includeTypes.some(id => taken(id, get(`${x} ${y} ${z}`).id)) || section === "wet" && includeTypes.includes(air.id)) yield {x, y, z};
    }
  }}),
};
function runBedrock(command: string): number {
  fake.commands.push(command);
  const tokens = command.split(" "), at = tokens.slice(1, 4).join(" ");
  if (tokens[0] === "clone") blocks.set(tokens.slice(7, 10).join(" "), get(at));
  else blocks.set(at, tokens[7] === "air" ? air : tokens[7] === button ? floor : {id: tokens[7]!, states: {}});
  return 1;
}

const candidates = ["north", "south", "west", "east"].map((facing): Block => ({id: button, states: {face: "floor", facing, powered: "false"}}));
const read = (at: Position) => get(at.join(" ")).id === button ? withRememberedFacing("minecraft:overworld", at, button, candidates) : [{id: get(at.join(" ")).id, states: {}}];
const facingAt = (x: number) => { const found = read([x, 0, 0]); return found.length === 1 ? found[0]!.states.facing : found.length; };
const value = (facing: string): BlockValue => ({kind: "block", id: button, tag: false, states: {face: "floor", facing}});
const write = (name: RememberedWrite["name"], positions: Position[], more: Partial<RememberedWrite> = {}): RememberedWrite =>
  ({name, positions, modes: new Set(), selects: false, read, ...more});

const saved = new Map<string, string | undefined>();
const structures: [string, [number, number, number], number[]][] = [["t:a", [2, 1, 1], [0, 0, 0, 0]]];
const start = (stored: [string, string][] = []) => setRememberedBlocks(new RememberedBlockRegistry(
  {types: [[button, button]], saved: [["minecraft:overworld", [0, 0, 0, 1, 1, 0, 0, 3]]], structures}, stored, (key, facing) => { saved.set(key, facing); }));
const key = (x: number) => containerLockKey("minecraft:overworld", [x, 0, 0]);

beforeEach(() => {
  blocks.clear();
  section = undefined;
  saved.clear();
  fake.commands.length = 0;
  for (const x of [0, 1, 2]) blocks.set(`${x} 0 0`, floor);
  start();
});

it("keeps the candidates that agree with the remembered facing, and all of them when it is unknown (#1341)", () => {
  expect([0, 1, 2].map(facingAt)).toEqual(["south", "east", 4]);
  forgetFacing("overworld", {x: 0, y: 0, z: 0});
  expect(facingAt(0)).toBe(4);
  // The converted value must not come back after a restart.
  expect([...saved]).toEqual([[`je2be:facing:${key(0)}`, "none"]]);
  start([[key(0), "none"], [key(2), "west"]]);
  expect([0, 1, 2].map(facingAt)).toEqual([4, "east", "west"]);
  forgetFacing("overworld", {x: 2, y: 0, z: 0});
  expect(saved.get(`je2be:facing:${key(2)}`)).toBeUndefined();
});

it("writes nothing when the facing of a block in the area is unknown", () => {
  const fill = (to: number) => writeSelected("overworld", write("fill", [[0, 0, 0], [to, 0, 0]], {selects: true, filter: value("south")}), `fill 0 0 0 ${to} 0 0 minecraft:stone replace ${button}`);
  expect(fill(2)).toEqual({success: false, error: "ambiguous Java block state: the facing of the block at 2 0 0 is not known"});
  expect(writeSelected("overworld", write("clone", [[0, 0, 0], [2, 0, 0], [5, 0, 0]], {selects: true, filter: value("south")}), "")).toMatchObject({success: false, error: expect.stringContaining("2 0 0")});
  expect(fake.commands).toEqual([]);
  expect(fill(1)).toEqual({success: true, result: 1});
  expect(fake.commands).toEqual(["fill 0 0 0 0 0 0 minecraft:stone"]);
  setRememberedBlocks(undefined);
  expect(fill(1)).toMatchObject({success: false, error: expect.stringContaining("is not remembered in this world")});
});

it("moves the facing with a filtered clone that overlaps itself", () => {
  blocks.set("2 0 0", air);
  const clone = write("clone", [[0, 0, 0], [1, 0, 0], [1, 0, 0]], {selects: true, filter: {...value("east"), states: {face: "floor"}}, modes: new Set(["filtered", "move"])});
  expect(writeSelected("overworld", clone, "")).toEqual({success: true, result: 2});
  expect(get("0 0 0")).toBe(air);
  expect([1, 2].map(facingAt)).toEqual(["south", "east"]);
});

it("copies only the filter's own type where Bedrock would copy others too, without any remembered facing (#1547)", () => {
  setRememberedBlocks(undefined);
  const stone: State = {id: "minecraft:stone", states: {}}, granite: State = {id: "minecraft:granite", states: {}};
  const row = (...states: State[]) => states.forEach((state, x) => blocks.set(`${x} 0 0`, state));
  const clone = (to: number, ...modes: string[]) => write("clone", [[0, 0, 0], [2, 0, 0], [to, 0, 0]], {shared: stone, modes: new Set(["filtered", ...modes])});
  row(stone, stone, stone);
  expect(mixesSharedIds("overworld", clone(5))).toBe(false);
  row(stone, granite, stone);
  expect(mixesSharedIds("overworld", clone(5))).toBe(true);
  expect(mixesSharedIds("overworld", write("clone", [[0, 0, 0], [2, 0, 0], [5, 0, 0]]))).toBe(false);
  // Granite at the destination is not stone already.
  blocks.set("5 0 0", granite);
  expect(writeSelected("overworld", clone(5), "")).toEqual({success: true, result: 2});
  expect([5, 6, 7].map(x => get(`${x} 0 0`))).toEqual([stone, air, stone]);
  expect(writeSelected("overworld", clone(1), "")).toMatchObject({success: false, error: expect.stringContaining("overlap")});
  expect(writeSelected("overworld", clone(1, "move"), "")).toEqual({success: true, result: 2});
  expect([0, 1, 2, 3].map(x => get(`${x} 0 0`))).toEqual([air, stone, air, stone]);
});

it("follows writes that Bedrock runs as a whole", () => {
  const settle = watchRemembered("overworld", write("setblock", [[0, 0, 0]], {placed: value("west")}), `setblock 0 0 0 ${button} ["facing_direction"=1]`)!;
  // Bedrock sees no change and fails, but Java turned the button.
  expect(settle(false)).toBe(1);
  expect(facingAt(0)).toBe("west");
  const same = watchRemembered("overworld", write("setblock", [[0, 0, 0]], {placed: value("west")}), `setblock 0 0 0 ${button} ["facing_direction"=1]`)!;
  expect(same(false)).toBe(0);
  const clone = watchRemembered("overworld", write("clone", [[0, 0, 0], [1, 0, 0], [5, 0, 0]]), "clone 0 0 0 1 0 0 5 0 0")!;
  for (const x of [5, 6]) blocks.set(`${x} 0 0`, floor);
  clone(true);
  expect([5, 6].map(facingAt)).toEqual(["west", "east"]);
});

it("remembers buttons placed in a section that never held a block (#1501)", () => {
  const forms: [RememberedWrite["name"], string, string[]][] = [["setblock", "setblock 8 0 0", []], ["fill", "fill 8 0 0 8 0 0", []], ["fill", "fill 8 0 0 8 0 0", ["keep"]], ["fill", "fill 8 0 0 8 0 0", ["replace", "air"]]];
  for (const [name, command, mode] of forms) {
    start();
    blocks.clear();
    section = "never";
    const positions: Position[] = name === "setblock" ? [[8, 0, 0]] : [[8, 0, 0], [8, 0, 0]];
    const settle = watchRemembered("overworld", write(name, positions, {placed: value("west"), modes: new Set(mode.slice(0, 1))}), [command, button, '["facing_direction"=1]', ...mode].join(" "))!;
    blocks.set("8 0 0", floor);
    expect(settle(true)).toBe(0);
    expect(facingAt(8), `${command} ${mode.join(" ")}`).toBe("west");
  }
});

it("leaves the buttons that a fill of air passes over, next to a waterlogged block (#1501)", () => {
  section = "wet";
  for (const mode of [["keep"], ["replace", "air"]]) {
    start();
    blocks.set("3 0 0", air);
    const settle = watchRemembered("overworld", write("fill", [[0, 0, 0], [3, 0, 0]], {placed: value("north"), modes: new Set(mode.slice(0, 1))}), `fill 0 0 0 3 0 0 ${button} ["facing_direction"=1] ${mode.join(" ")}`)!;
    blocks.set("3 0 0", floor);
    expect(settle(true)).toBe(0);
    expect([0, 1, 3].map(facingAt), mode.join(" ")).toEqual(["south", "east", "north"]);
  }
});

it("takes the facings of a structure, turned with it", () => {
  for (const x of [8, 9]) blocks.set(`${x} 0 0`, floor);
  rememberStructure("overworld", undefined, 'structure load "t:a" 8 0 0 180_degrees none');
  expect([8, 9].map(facingAt)).toEqual([4, "south"]);
  rememberStructure("overworld", undefined, 'structure load "t:other" 8 0 0');
  expect(facingAt(8)).toBe(4);
});
