import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({blocks: new Map<string, string>(), power: 0, tick: 0, commands: [] as string[]}));
vi.mock("@minecraft/server", () => ({
  system: {get currentTick() { return fake.tick; }},
  world: {
    getDimension: () => ({getBlock: ({x, y, z}: {x: number; y: number; z: number}) => blockAt(x, y, z)}),
    structureManager: {get: (id: string) => id === "je2be:a" ? {size: {x: 3, y: 1, z: 2}} : undefined},
  },
}));
vi.mock("./native.ts", () => ({bedrockDimension: (id: string) => id}));
vi.mock("./host-api.ts", () => ({nativeCommand: (_: string, command: string) => {
  fake.commands.push(command);
  return {ok: true, value: {status: "known", successCount: 1}};
}}));
import { child, containerLockKey, nbt, type LoadBlock } from "@je2be/core/host";
import type { Block } from "@minecraft/server";
import { editLoadBlock, LoadBlockRegistry, loadBlockRoot, setLoadBlockRegistry, sweepLoadBlocks, trackLoadBlocks } from "./load-blocks.ts";

const blockAt = (x: number, y: number, z: number) => {
  const typeId = fake.blocks.get(`${x} ${y} ${z}`);
  return typeId === undefined ? undefined : {typeId, location: {x, y, z}, dimension: {id: "minecraft:overworld"},
    permutation: {getState: (name: string) => name === "torch_facing_direction" ? "top" : true}, getRedstonePower: () => fake.power};
};
const block = () => blockAt(0, 0, 0) as unknown as Block;
const key = containerLockKey("minecraft:overworld", [0, 0, 0]);
const settings: LoadBlock = {name: "probe:a", offset: [0, 4, 0], rotation: "none", mirror: "none", ignoreEntities: true, powered: false};
const saved = new Map<string, string>();
const prefix = "je2be:load_block:";
let registry: LoadBlockRegistry;
const use = (more: Partial<LoadBlock> = {}, stored: [string, string][] = []) => setLoadBlockRegistry(registry = new LoadBlockRegistry(
  [[key, {...settings, ...more}]], [["probe:a", "je2be:a"], ["probe:lost", "je2be:lost"]], stored, (id, value) => { if (value !== undefined) saved.set(id, value); }));
const set = (at: string, type: string) => {
  const settle = trackLoadBlocks("overworld", [0, 0, 0], `setblock ${at} ${type}`);
  fake.blocks.set(at, `minecraft:${type}`);
  settle?.();
};
const loaded = () => fake.commands.splice(0);

beforeEach(() => {
  fake.blocks.clear();
  saved.clear();
  fake.commands = [];
  fake.power = fake.tick = 0;
  fake.blocks.set("0 0 0", "minecraft:structure_block");
  use();
});

it("loads within the command that turns the power on, once per pulse (#1048)", () => {
  set("0 1 0", "redstone_block");
  expect(loaded()).toEqual(['structure load "je2be:a" 0 4 0 0_degrees none false true']);
  set("0 -1 0", "redstone_block");
  set("0 1 0", "air");
  expect([loaded(), registry.get(key)!.powered]).toEqual([[], true]);
  set("0 -1 0", "air");
  expect(registry.get(key)!.powered).toBe(false);
  set("0 2 0", "redstone_block");
  expect(loaded()).toEqual([]);
  set("0 1 0", "redstone_block");
  expect(loaded()).toHaveLength(1);
});

it("counts a standing torch, except for the block it stands on", () => {
  set("0 1 0", "redstone_torch");
  expect(loaded()).toEqual([]);
  set("0 -1 0", "redstone_torch");
  expect(loaded()).toHaveLength(1);
});

it("corrects the origin of rotated templates", () => {
  use({rotation: "180", ignoreEntities: false});
  set("0 1 0", "redstone_block");
  expect(loaded()).toEqual(['structure load "je2be:a" -2 4 -1 180_degrees none true true']);
});

it("warns once for a template that cannot be placed", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const name of ["probe:none", "probe:lost", ""]) {
    use({name});
    for (let i = 0; i < 2; i++) { set("0 1 0", "redstone_block"); set("0 1 0", "air"); }
  }
  expect(loaded()).toEqual([]);
  expect(warn.mock.calls.map(([line]) => /probe:\w+/.exec(String(line))![0])).toEqual(["probe:none", "probe:lost"]);
  warn.mockRestore();
});

it("stores the name that Java would keep and restores it after a restart", () => {
  const rename = (value: string) => editLoadBlock(block(), root => { root.value.set("name", nbt.string(value)); return {success: true, result: 1}; });
  const name = () => child(loadBlockRoot(block())!, "name")?.value;
  rename("c");
  expect(name()).toBe("minecraft:c");
  use({}, [...saved].map(([id, value]) => [id.slice(prefix.length), value]));
  expect(name()).toBe("minecraft:c");
  rename("Bad Name");
  expect(name()).toBe("");
});

it("follows circuits by polling, but not power that is older than the world start", () => {
  const until = (tick: number) => { for (; fake.tick <= tick; fake.tick++) sweepLoadBlocks(); };
  until(30);
  fake.power = 15;
  until(31);
  expect(loaded()).toHaveLength(1);
  until(40);
  expect(loaded()).toEqual([]);
  use();
  until(80);
  expect([loaded(), registry.get(key)!.powered]).toEqual([[], true]);
});

it("loads for power placed right after the world start, unless a neighbor was not loaded yet", () => {
  const neighbors = ["1 0 0", "-1 0 0", "0 1 0", "0 -1 0", "0 0 1", "0 0 -1"];
  for (const at of neighbors) fake.blocks.set(at, "minecraft:air");
  sweepLoadBlocks();
  fake.tick = 1;
  fake.blocks.set("0 1 0", "minecraft:redstone_block");
  sweepLoadBlocks();
  expect(loaded()).toHaveLength(1);
  for (const missing of [true, false]) {
    use();
    if (missing) fake.blocks.delete("0 1 0");
    sweepLoadBlocks();
    fake.blocks.set("0 1 0", "minecraft:redstone_block");
    sweepLoadBlocks();
    expect(loaded()).toEqual([]);
  }
});

it("forgets a block that is gone and keeps one that is not loaded", () => {
  fake.blocks.delete("0 0 0");
  sweepLoadBlocks();
  expect(registry.size).toBe(1);
  fake.blocks.set("0 0 0", "minecraft:air");
  sweepLoadBlocks();
  expect([registry.size, saved.get(prefix + key)]).toEqual([0, "null"]);
  use({}, [[key, "null"]]);
  expect(registry.size).toBe(0);
});
