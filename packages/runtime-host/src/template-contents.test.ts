import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({loaded: true, tick: 0, entities: [] as unknown[], locks: [] as unknown[]}));
vi.mock("@minecraft/server", () => ({
  system: {get currentTick() { return fake.tick; }},
  world: {getDimension: (id: string) => ({id, heightRange: {min: -64, max: 320}, isChunkLoaded: () => fake.loaded}), getDynamicPropertyIds: () => []},
}));
vi.mock("./restore.ts", () => ({placeEntity: ({type, dimension, pos, rot}: Record<string, unknown>) => { fake.entities.push({type, dimension, pos, rot}); }}));
vi.mock("./container-locks.ts", () => ({placeContainerLock: (...args: unknown[]) => { fake.locks.push(args); }}));
import { child, nbt, serializeStorage, type NbtCompound, type RuntimeState, type TemplateContents } from "@je2be/core/host";
import { loadTemplateContents, setTemplateContents, setTemplateState, sweepTemplateContents, type TemplateLoad } from "./template-contents.ts";

const stack = (slot: number, id: string) => nbt.compound({Slot: nbt.byte(slot), id: nbt.string(id), count: nbt.int(1)});
const room: TemplateContents = {
  entities: [{type: "minecraft:pig", pos: {x: 0.5, y: 1, z: 0.25}, rot: {x: 0, y: 30}, tags: [], fields: {}} as unknown as TemplateContents["entities"][number]],
  containers: [
    {pos: [1, 0, 0], items: serializeStorage(nbt.compound({Items: nbt.list("compound", [stack(0, "minecraft:apple"), stack(1, "minecraft:bad"), stack(2, "minecraft:bone")])}))},
    {pos: [2, 0, 0], lock: {partner: [1, 0, 0]} as unknown as NonNullable<TemplateContents["containers"][number]["lock"]>},
  ],
};
const load: TemplateLoad = {name: "probe:room", dimension: "minecraft:overworld", origin: [10, 60, 20], rotation: "180", mirror: "none", ignoreEntities: false};
const saved = new Map<string, string | undefined>();
const prefix = "je2be:load_contents:";
let written: [string, string[]][];
const state = () => ({lootTables: new Map(), host: {editBlockNbt: (_: string, at: number[], edit: (root: NbtCompound) => unknown) => {
  const root = nbt.compound({});
  edit(root);
  const items = child(root, "Items"), ids = items?.type === "list" ? items.value.map(item => String(child(item, "id")?.value)) : [];
  if (ids.includes("minecraft:bad")) return {success: false, error: "bad item"};
  written.push([at.join(" "), ids]);
  return {success: true, result: 1};
}}}) as unknown as RuntimeState;
const start = (stored: [string, string][] = []) => {
  setTemplateContents([["probe:room", room]], stored, (key, value) => { if (value === undefined) saved.delete(key); else saved.set(key, value); });
  setTemplateState(state());
};

beforeEach(() => {
  Object.assign(fake, {loaded: true, tick: 0, entities: [], locks: []});
  saved.clear();
  written = [];
  start();
});

it("restores a rotated room, and only the stacks that Bedrock accepts (#1067)", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  loadTemplateContents("a", load);
  expect(written.at(-1)).toEqual(["9 60 20", ["minecraft:apple", "minecraft:bone"]]);
  expect(fake.locks).toEqual([["minecraft:overworld", {x: 8, y: 60, z: 20}, {partner: [7, 60, 20]}]]);
  expect(fake.entities).toEqual([{type: "minecraft:pig", dimension: "minecraft:overworld", pos: {x: 10.5, y: 61, z: 20.75}, rot: {x: 0, y: -150}}]);
  expect(warn.mock.calls.map(([line]) => String(line))).toEqual([expect.stringContaining("item minecraft:bad at minecraft:overworld 9 60 20: bad item")]);
  warn.mockRestore();
});

it("leaves the entities out when the block ignores them", () => {
  loadTemplateContents("a", {...load, ignoreEntities: true});
  expect([fake.entities.length, fake.locks.length]).toEqual([0, 1]);
});

it("keeps a room for an unloaded chunk through a restart, and restores it once", () => {
  const until = (tick: number) => { for (; fake.tick <= tick; fake.tick++) sweepTemplateContents(); };
  fake.loaded = false;
  loadTemplateContents("a", {...load, rotation: "none"});
  loadTemplateContents("a", load);
  expect([...saved.keys()]).toEqual([prefix + "a"]);
  until(50);
  start([...saved].map(([key, value]) => [key.slice(prefix.length), value!]));
  until(100);
  expect(fake.entities).toEqual([]);
  fake.loaded = true;
  until(110);
  expect(fake.entities).toEqual([]);
  until(200);
  expect(fake.entities).toMatchObject([{pos: {x: 10.5}}]);
  expect(saved.size).toBe(0);
});
