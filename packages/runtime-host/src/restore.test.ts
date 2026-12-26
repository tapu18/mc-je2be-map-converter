import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NbtCompound, PlacedEntity } from "@je2be/core/host";

type Query = {type?: string; location?: {x: number; y: number; z: number}; maxDistance?: number};
class FakeEntity {
  readonly id = `e${fake.next++}`;
  get isValid() { return fake.entities.includes(this); }
  get dimension() { return world.getDimension("overworld"); }
  readonly properties = new Map<string, unknown>();
  readonly tags = new Set<string>();
  readonly typeId: string;
  readonly location: {x: number; y: number; z: number};
  constructor(typeId: string, location: {x: number; y: number; z: number}) { this.typeId = typeId; this.location = location; }
  getDynamicProperty(key: string) { return this.properties.get(key); }
  setDynamicProperty(key: string, value: unknown) { this.properties.set(key, value); }
  addTag(tag: string) { this.tags.add(tag); return true; }
  hasTag(tag: string) { return this.tags.has(tag); }
  setRotation() {}
  triggerEvent() {}
  getComponent() { return undefined; }
  remove() { fake.entities.splice(fake.entities.indexOf(this), 1); }
}
const fake = vi.hoisted(() => ({properties: new Map<string, unknown>(), entities: [] as FakeEntity[], queries: [] as unknown[], next: 0, setScore: vi.fn(),
  max: 300, busy: 0, areas: new Map<string, number>(), log: [] as string[], loads: [] as number[], beforeLoad: undefined as ((chunks: number) => void) | undefined}));
const used = () => [...fake.areas.values()].reduce((sum, chunks) => sum + chunks, 0);
vi.mock("@minecraft/server", () => ({
  system: {waitTicks: async () => {}},
  TextPrimitive: class {},
  TickingAreaError: class extends Error { reason = "OverChunkLimit"; },
  TickingAreaErrorReason: {OverChunkLimit: "OverChunkLimit"},
  world: {
    getAllPlayers: () => [],
    getEntity: (id: string) => fake.entities.find(entity => entity.id === id),
    scoreboard: {getObjective: () => ({setScore: fake.setScore})},
    getDynamicProperty: (key: string) => fake.properties.get(key),
    setDynamicProperty: (key: string, value: unknown) => fake.properties.set(key, value),
    tickingAreaManager: {
      hasTickingArea: (name: string) => fake.areas.has(name),
      removeTickingArea: (name: string) => { fake.areas.delete(name); fake.log.push("-" + name); },
      get maxChunkCount() { return fake.max; },
      get chunkCount() { return fake.busy + used(); },
    },
    getDimension: () => ({
      getEntities: (query?: Query) => {
        fake.queries.push(query);
        return fake.entities.filter(entity => (!query?.type || entity.typeId === query.type) && (!query?.location || query.maxDistance === undefined
          || Math.hypot(entity.location.x - query.location.x, entity.location.y - query.location.y, entity.location.z - query.location.z) <= query.maxDistance));
      },
      spawnEntity: (type: string, location: {x: number; y: number; z: number}) => {
        const entity = new FakeEntity(type, location);
        fake.entities.push(entity);
        return entity;
      },
    }),
  },
}));
vi.mock("./ticking-area.ts", () => ({loadTickingArea: async (name: string, {from, to}: {from: {x: number; z: number}; to: {x: number; z: number}}) => {
  const chunks = ((to.x - from.x) / 16 + 1) * ((to.z - from.z) / 16 + 1);
  fake.loads.push(chunks);
  fake.beforeLoad?.(chunks);
  if (fake.busy + used() + chunks > fake.max) throw new (TickingAreaError as unknown as new () => Error)();
  fake.areas.set(name, chunks);
  fake.log.push("+" + name);
}}));
import { TickingAreaError, world } from "@minecraft/server";
import { nbt } from "@je2be/core/host";
import { spawnInteraction } from "./interaction.ts";
import { spawnDisplay } from "./display.ts";
import { spawnMarker } from "./marker.ts";
import { restoreEntities } from "./restore.ts";

beforeEach(() => { fake.properties.clear(); fake.entities.length = 0; fake.queries.length = 0;
  fake.busy = 0; fake.areas.clear(); fake.log.length = 0; fake.loads.length = 0; fake.beforeLoad = undefined; });

const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const placed = (type: string, index: number): PlacedEntity => ({
  type, uuid: uuid(index), dimension: "overworld", pos: {x: index * 2, y: 64, z: 0}, rot: {x: 0, y: 0},
  persistent: true, tags: [`t${index}`], scores: [], equipment: [],
});

describe.each([["je2be:marker", spawnMarker], ["je2be:interaction", spawnInteraction]] as const)("%s", (type, spawn) => {
  it("restores saved entities by searching only their own position (#836)", async () => {
    const entries = [0, 1, 2].map(index => placed(type, index));
    expect(await restoreEntities(entries)).toMatchObject({failures: 0, pending: 0});
    expect(fake.entities.map(entity => [...entity.tags])).toEqual([["t0"], ["t1"], ["t2"]]);
    expect(fake.queries).toEqual(entries.map(({pos}) => ({type, location: pos, maxDistance: 1})));
  });

  it("keeps a finished entity and replaces an unfinished one when an interrupted restore resumes", async () => {
    const entries = [0, 1].map(index => placed(type, index));
    await restoreEntities(entries);
    const [finished, unfinished] = [...fake.entities];
    unfinished!.properties.delete(`${type}_ready`);
    fake.properties.clear();
    expect(await restoreEntities(entries)).toMatchObject({failures: 0});
    expect(fake.entities).toHaveLength(2);
    expect(fake.entities).toContain(finished);
    expect(fake.entities).not.toContain(unfinished);
  });

  it("summons at the position of the command, not at `Pos` (#1358)", () => {
    spawn("overworld", {x: 8.5, y: -50, z: 8.5}, nbt.compound({Pos: nbt.list("double", [20.5, -40, 20.5].map(nbt.double))}));
    expect(fake.entities.map(entity => entity.location)).toEqual([{x: 8.5, y: -50, z: 8.5}]);
  });

  it("still rejects a summon whose Java UUID is in use anywhere", async () => {
    await restoreEntities([placed(type, 1)]);
    expect(() => spawn("overworld", {x: 500, y: 64, z: 500}, nbt.compound({}), uuid(1))).toThrow("already exists");
    expect(fake.entities).toHaveLength(1);
  });
});

const summons = {
  marker: spawnMarker,
  interaction: spawnInteraction,
  display: (dimension: string, position: {x: number; y: number; z: number}, initial: NbtCompound) => spawnDisplay(dimension, position, "minecraft:item_display", initial),
};
describe.each(Object.entries(summons))("Java UUID of a summoned %s (#1509)", (kind, summon) => {
  const at = {x: 0, y: 64, z: 0};
  const named = () => nbt.compound({UUID: {type: "intArray", value: Int32Array.of(1509, Object.keys(summons).indexOf(kind), 3, 4)}});

  it("searches no entity for a random UUID", () => {
    for (let i = 0; i < 3; i++) summon("overworld", at, nbt.compound({}));
    expect(fake.queries).toEqual([]);
    expect(new Set(fake.entities.map(entity => entity.getDynamicProperty("je2be:java_uuid"))).size).toBe(3);
  });

  it("rejects a UUID in use, and allows it again after the entity is gone", () => {
    summon("overworld", at, named());
    for (let i = 0; i < 2; i++) expect(() => summon("overworld", at, named())).toThrow("already exists");
    const [first] = fake.entities;
    first!.remove();
    summon("overworld", at, named());
    expect(fake.entities).toHaveLength(1);
    expect(() => summon("overworld", at, named())).toThrow("already exists");
  });

  it("sees an entity that was unloaded and came back, also with another ID", () => {
    summon("overworld", at, named());
    expect(() => summon("overworld", at, named())).toThrow("already exists");
    const [unloaded] = fake.entities.splice(0);
    fake.entities.push(unloaded!);
    expect(() => summon("overworld", at, named())).toThrow("already exists");
    fake.entities.length = 0;
    const other = new FakeEntity("minecraft:cow", at);
    other.setDynamicProperty("je2be:java_uuid", unloaded!.getDynamicProperty("je2be:java_uuid"));
    fake.entities.push(other);
    expect(() => summon("overworld", at, named())).toThrow("already exists");
  });

  it("allows a UUID that its entity no longer has", () => {
    summon("overworld", at, named());
    expect(() => summon("overworld", at, named())).toThrow("already exists");
    fake.entities[0]!.setDynamicProperty("je2be:java_uuid", uuid(9));
    summon("overworld", at, named());
    expect(fake.entities).toHaveLength(2);
  });
});

describe.each(["minecraft:armor_stand", "minecraft:villager_v2"])("ordinary %s (#857)", type => {
  it("does not spawn again what an interrupted restore already placed, even if it moved", async () => {
    const entries = [0, 1, 2].map(index => placed(type, index));
    await restoreEntities(entries.slice(0, 2));
    const [first, second] = [...fake.entities];
    second!.location.z += 5;
    // The entities were saved but the progress was not.
    fake.properties.clear();
    fake.queries.length = 0;
    expect(await restoreEntities(entries)).toMatchObject({failures: 0, pending: 0});
    expect(fake.entities).toHaveLength(3);
    expect(fake.entities.slice(0, 2)).toEqual([first, second]);
    expect(fake.entities.map(entity => entity.getDynamicProperty("je2be:java_uuid"))).toEqual([0, 1, 2].map(uuid));
    // One search per type and loaded area keeps the restore linear.
    expect(fake.queries).toEqual([{type}]);
  });

  it("restores the scores of an entity it keeps", async () => {
    const entry: PlacedEntity = {...placed(type, 0), scores: [["points", 7]]};
    await restoreEntities([entry]);
    fake.properties.clear();
    fake.setScore.mockClear();
    await restoreEntities([entry]);
    expect(fake.setScore).toHaveBeenCalledExactlyOnceWith(fake.entities[0], 7);
  });
});

describe("chunk limit (#853)", () => {
  const grid = (): PlacedEntity[] => Array.from({length: 64}, (_, i) => ({
    ...placed("je2be:marker", i), pos: {x: 16 * (i >> 3), y: 64, z: 16 * (i % 8)},
  }));
  const distant = (): PlacedEntity => ({...placed("je2be:marker", 64), pos: {x: 1024, y: 64, z: 1024}});
  const tags = () => fake.entities.map(entity => [...entity.tags][0]);
  const all = Array.from({length: 65}, (_, i) => `t${i}`);

  it("splits a batch that does not fit into rectangles that do", async () => {
    fake.busy = 256;
    expect(await restoreEntities([...grid(), distant()])).toMatchObject({failures: 0, pending: 0, loaded: 3});
    expect(fake.loads).toEqual([64, 40, 24, 1]);
    expect(tags()).toEqual(all);
    expect(fake.properties.get("je2be:entity_progress")).toBe(65);
    expect(fake.properties.get("je2be:entity_retry:0")).toBeUndefined();
  });

  it("keeps halving when the reported room is not really available", async () => {
    fake.beforeLoad = chunks => { if (chunks > 10) throw new (TickingAreaError as unknown as new () => Error)(); };
    expect(await restoreEntities(grid())).toMatchObject({failures: 0, pending: 0, loaded: 8});
    expect(fake.loads).toEqual([64, 32, 16, ...Array<number>(8).fill(8)]);
  });

  it("resumes a partly restored batch without repeating its finished rectangles", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.busy = 256;
    fake.beforeLoad = chunks => { if (chunks === 24) fake.busy = 300; };
    expect(await restoreEntities([...grid(), distant()])).toMatchObject({pending: 2, missing: 25, loaded: 1});
    expect(tags()).toEqual(all.slice(0, 40));
    expect(fake.properties.get("je2be:entity_retry:0")).toBe(40);
    fake.busy = 0;
    fake.beforeLoad = undefined;
    fake.loads.length = 0;
    expect(await restoreEntities([...grid(), distant()])).toMatchObject({failures: 0, pending: 0, loaded: 2});
    expect(fake.loads).toEqual([24, 1]);
    expect(tags()).toEqual(all);
  });

  it("defers a batch that failed for another reason without splitting it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fake.beforeLoad = chunks => { if (chunks === 64) throw Error("ticking area did not load"); };
    expect(await restoreEntities([...grid(), distant()])).toMatchObject({pending: 1, missing: 64, loaded: 1});
    expect(fake.loads).toEqual([64, 1]);
    expect(tags()).toEqual(["t64"]);
  });
});

describe("rectangles that share chunks (#1604)", () => {
  // In the order of the converter. The second rectangle, x 2..3 and z 8..14, covers the chunk (2, 8) of the first.
  const entries = [[3, 5], [1, 8], [2, 8], [2, 14], [3, 8]].map(([x, z], index): PlacedEntity => ({
    ...placed("je2be:marker", index), pos: {x: x! * 16, y: 64, z: z! * 16},
  }));
  const [first, second] = ["je2be_entity_init", "je2be_entity_init_next"];

  it("keeps the area until the next one has loaded", async () => {
    expect(await restoreEntities(entries)).toMatchObject({failures: 0, pending: 0, loaded: 2});
    expect(fake.log).toEqual([`+${first}`, `+${second}`, `-${first}`, `-${second}`]);
    expect(fake.entities).toHaveLength(5);
  });

  it("releases it first when there is no room for both", async () => {
    fake.busy = 300 - 14;
    expect(await restoreEntities(entries)).toMatchObject({failures: 0, pending: 0, loaded: 2});
    expect(fake.log).toEqual([`+${first}`, `-${first}`, `+${first}`, `-${first}`]);
    expect(fake.entities).toHaveLength(5);
  });
});
