import { beforeEach, expect, it, vi } from "vitest";

type Fake = {id: string; typeId: string; tags: string[]; getTags(): string[]; isValid: boolean; dimension: {id: string}};
const fake = vi.hoisted(() => ({entities: [] as unknown[], queries: 0, tagReads: 0}));
vi.mock("@minecraft/server", () => ({
  GameMode: {},
  world: {
    getEntity: (id: string) => (fake.entities as Fake[]).find(e => e.id === id),
    getDimension: (id: string) => ({id: `minecraft:${id}`, getEntities: ({tags = [], type}: {tags?: string[]; type?: string} = {}) => {
      fake.queries++;
      return (fake.entities as Fake[]).filter(e => e.dimension.id === `minecraft:${id}` && tags.every(t => e.tags.includes(t)) && (!type || e.typeId === type));
    }}),
  },
}));
import { NATIVE_FAILED } from "./diagnostics.ts";
import { EntityRoster } from "./entity-roster.ts";

const add = (n: number, typeId: string, ...tags: string[]) => {
  const entity: Fake = {id: String(-(2 ** 32) + n), typeId, tags, getTags: () => { fake.tagReads++; return [...entity.tags]; }, isValid: true, dimension: {id: "minecraft:overworld"}};
  fake.entities.push(entity);
  return entity;
};
const done = {success: true, result: 1}, failed = {success: false, error: NATIVE_FAILED};
const tagged = (tag: string) => ({tags: [tag], playersOnly: false});
/** The enumerations that a selection needed: one query in each of the three dimensions. */
const enumerations = (run: () => unknown) => { const before = fake.queries; run(); return (fake.queries - before) / 3; };
let roster: EntityRoster;
beforeEach(() => {
  fake.entities.length = 0; fake.queries = 0; fake.tagReads = 0;
  add(2, "minecraft:pig", "a"); add(1, "minecraft:cow", "a", "b"); add(3, "minecraft:pig");
  roster = new EntityRoster();
});

it("keeps a listing only inside a tick, in creation order", () => {
  expect(enumerations(() => { roster.select(); roster.select(); })).toBe(2);
  roster.begin();
  expect(roster.select().map(e => e.type)).toEqual(["minecraft:cow", "minecraft:pig", "minecraft:pig"]);
  expect(enumerations(() => roster.select())).toBe(0);
  expect(roster.select({tags: [], playersOnly: false, type: "minecraft:pig"}).map(e => e.id)).toEqual([String(-(2 ** 32) + 2), String(-(2 ** 32) + 3)]);
  roster.end();
  expect(enumerations(() => roster.select())).toBe(1);
});

it("reads the tags of an entity again only after they may have changed", () => {
  roster.begin();
  expect(roster.select()[0]!.tags).toEqual(["a", "b"]);
  expect(roster.select()[0]!.tags).toEqual(["a", "b"]);
  expect(fake.tagReads).toBe(1);
  const before = roster.select()[0]!;
  (fake.entities[1] as Fake).tags.push("c");
  roster.native("tag @s add c", () => done);
  expect(roster.select()[0]!.tags).toEqual(["a", "b", "c"]);
  // A wrapper reads on first use.
  expect(before.tags).toEqual(["a", "b", "c"]);
  roster.end();
  (fake.entities[1] as Fake).tags.push("d");
  expect(roster.select()[0]!.tags).toEqual(["a", "b", "c", "d"]);
});

const ids = (hint?: Parameters<EntityRoster["select"]>[0]) => roster.select(hint).map(e => Number(e.id) + 2 ** 32);
/** Make the next tag query build the index: BE has answered one since the last change. */
const indexed = () => { roster.select(); roster.select(tagged("none")); roster.select(tagged("none 2")); };

it("answers any set of tags from one enumeration, in creation order", () => {
  add(4, "minecraft:player", "b", "a");
  roster.begin(); indexed();
  expect(enumerations(() => {
    expect(ids(tagged("a"))).toEqual([1, 2, 4]);
    expect(ids({tags: ["a", "b"], playersOnly: false})).toEqual([1, 4]);
    expect(ids({tags: ["a"], playersOnly: true})).toEqual([4]);
    expect(ids({tags: ["a"], playersOnly: false, type: "minecraft:pig"})).toEqual([2]);
    expect(ids(tagged("x"))).toEqual([]);
  })).toBe(0);
});

it("asks BE while an enumeration of the whole world would cost more", () => {
  for (let n = 4; n <= 200; n++) add(n, "minecraft:pig");
  roster.begin(); roster.select();
  // ceil(200 / 60) queries, then the index.
  expect(enumerations(() => { for (let n = 0; n < 20; n++) roster.select(tagged(`t${n}`)); })).toBe(4);
  expect(fake.tagReads).toBe(200);
});

it("asks BE for a changed tag only, and reads the tags again when that costs more", () => {
  roster.begin(); indexed();
  (fake.entities[2] as Fake).tags.push("b");
  roster.native("tag @s add b", () => done);
  expect(enumerations(() => expect(ids(tagged("a"))).toEqual([1, 2]))).toBe(0);
  expect(enumerations(() => expect(ids(tagged("b"))).toEqual([1, 3]))).toBe(1);
  expect(enumerations(() => expect(ids({tags: ["b", "a"], playersOnly: false})).toEqual([1]))).toBe(0);
});

it("takes a summoned entity into the index, and enumerates again when the summon fails or is of another kind", () => {
  roster.begin(); indexed(); roster.select(tagged("a")); roster.select(tagged("b"));
  const summon = (name: string, n: number, success = true, args: unknown[] = []) => roster.operation(name, args, () => {
    const {id} = add(n, "je2be:marker", "a", "new");
    // Nothing kept answers a selection inside the operation.
    expect(roster.select()).toHaveLength(fake.entities.length);
    return success ? {success, entity: id} : {success};
  });
  summon("summonMarker", 10);
  expect(enumerations(() => {
    expect(ids()).toEqual([1, 2, 3, 10]);
    expect(ids(tagged("a"))).toEqual([1, 2, 10]);
    expect(ids(tagged("b"))).toEqual([1]);
    expect(ids(tagged("new"))).toEqual([10]);
  })).toBe(0);
  let n = 11;
  for (const [name, success, args] of [["summonMarker", false, []], ["summonEntity", true, []], ["summonDisplay", true, [0, 0, 0, 0, 0, {}]]] as const) {
    summon(name, n++, success, [...args]);
    expect(enumerations(() => roster.select())).toBe(1);
  }
  // Not the last in creation order.
  summon("summonMarker", 0);
  expect(enumerations(() => expect(ids()).toEqual([0, 1, 2, 3, 10, 11, 12, 13]))).toBe(1);
});

it("lists dimension by dimension, and takes a summoned entity into the index only at the end", () => {
  const nether = {id: "minecraft:nether"};
  add(0, "minecraft:pig", "a").dimension = nether;
  roster.begin(); indexed();
  expect(ids()).toEqual([1, 2, 3, 0]);
  expect(ids(tagged("a"))).toEqual([1, 2, 0]);
  const summon = (n: number, dimension?: {id: string}) => roster.operation("summonMarker", [], () => {
    const entity = add(n, "je2be:marker", "a");
    if (dimension) entity.dimension = dimension;
    return {success: true, entity: entity.id};
  });
  summon(4, nether);
  expect(enumerations(() => expect(ids()).toEqual([1, 2, 3, 0, 4]))).toBe(0);
  expect(ids(tagged("a"))).toEqual([1, 2, 0, 4]);
  summon(5);
  expect(enumerations(() => expect(ids()).toEqual([1, 2, 3, 5, 0, 4]))).toBe(1);
  expect(ids(tagged("a"))).toEqual([1, 2, 5, 0, 4]);
});

it("keeps listings over writes of fields that only the entity has, and reads tags again when they were written", () => {
  roster.begin(); indexed();
  const write = (fields: object) => roster.operation("writeEntityFields", ["1", fields], () => { (fake.entities[0] as Fake).tags = ["b"]; return done; });
  write({data: {}, tags: undefined});
  expect(enumerations(() => { roster.select(); roster.select(tagged("a")); })).toBe(0);
  write({data: {}, tags: ["b"]});
  expect(enumerations(() => roster.select())).toBe(0);
  expect(ids(tagged("b"))).toEqual([1, 2]);
  expect(roster.select()[1]!.tags).toEqual(["b"]);
  write({Health: 0});
  expect(enumerations(() => roster.select())).toBe(1);
});

it.each(["kill @e[tag=x]", "execute as @a at @s run kill @e[type=pig]", "tp @s 0 0 0", "teleport @e[tag=x] 0 0 0", "effect @a levitation"])("forgets everything after %s unless BE counted no target", command => {
  roster.begin(); indexed();
  roster.native(command, () => failed);
  expect(enumerations(() => { roster.select(); roster.select(tagged("a")); })).toBe(0);
  for (const run of [() => done, () => ({success: false, error: "other"}), () => { throw Error("x"); }]) {
    try { roster.native(command, run); } catch { /* forgotten all the same */ }
    expect(enumerations(() => roster.select())).toBe(1);
  }
});

it.each([
  "gamerule commandblockoutput", "execute in overworld positioned 1.0 2.0 3.0 run gamerule commandblockoutput",
  "execute as @a at @s run execute if block ~ ~ ~ stone run playsound random.click @s", 'tellraw @a {"rawtext":[{"text":"x"}]}',
])("keeps listings over %s", command => {
  roster.begin(); roster.select(); roster.select(tagged("a"));
  roster.native(command, () => done);
  expect(enumerations(() => { roster.select(); roster.select(tagged("a")); })).toBe(0);
});

it.each([
  "summon pig", "setblock 0 0 0 air destroy", "gamerule keepinventory true", "function x", "tag @e[name=\" run say \"] add a",
  'execute as @e[name=" run say "] run kill @s', 'execute as @e[name="x run say y"] run kill @s', "say a\nkill @e", "tag @s add z\nkill @e", "kill @e\nsummon pig",
])("enumerates again after %s, also when it fails or throws", command => {
  for (const run of [() => done, () => failed, () => { throw Error("x"); }]) {
    roster.begin(); roster.select(); roster.select(tagged("a"));
    try { roster.native(command, run); } catch { /* the listing is gone all the same */ }
    expect(enumerations(() => { roster.select(); roster.select(tagged("a")); })).toBe(2);
  }
});

it("forgets only the listings of a changed tag, and none when BE counted no target", () => {
  roster.begin();
  const all = () => { roster.select(); roster.select(tagged("a")); roster.select(tagged("b")); };
  all();
  for (const command of ["tag @e[type=pig] add a", "execute as @e positioned 1.0 2.0 3.0 run tag @s remove a"]) {
    expect(enumerations(() => { roster.native(command, () => failed); all(); })).toBe(0);
    for (const result of [done, {success: false, error: "other"}]) {
      roster.native(command, () => result);
      expect(enumerations(() => { roster.select(); roster.select(tagged("b")); })).toBe(0);
      all();
    }
  }
  (fake.entities[2] as Fake).tags.push("b");
  roster.native("tag @s add b", () => done);
  expect(roster.select(tagged("b"))).toHaveLength(2);
});

it("keeps nothing while a Bedrock implementation runs, nor from before it", () => {
  roster.begin(); roster.select();
  roster.changing(() => {
    expect(roster.select()).toHaveLength(3);
    add(4, "minecraft:pig");
    expect(roster.select()).toHaveLength(4);
    add(5, "minecraft:pig");
  });
  expect(roster.select()).toHaveLength(5);
});

it("lists what a running command has done so far to a selection nested in it", () => {
  roster.begin(); roster.select();
  roster.native("function x", () => {
    add(4, "minecraft:pig");
    expect(roster.select()).toHaveLength(4);
    add(5, "minecraft:pig");
    return done;
  });
  expect(roster.select()).toHaveLength(5);
});

it("keeps an entity looked up by its ID until something may have changed it", () => {
  const found = vi.fn(() => roster.select()[0]), lookups = (run: () => unknown) => { found.mockClear(); run(); return found.mock.calls.length; };
  const look = () => roster.byId("x", found);
  expect(lookups(() => { look(); look(); })).toBe(2);
  roster.begin();
  expect(lookups(() => { expect(look()).toBe(look()); roster.byId("y", found); })).toBe(2);
  for (const command of ["gamerule commandblockoutput", "execute as @a at @s run playsound random.click @s"]) {
    expect(lookups(() => { roster.native(command, () => done); look(); }), command).toBe(0);
  }
  // What it has read includes the tags, whichever tag changed.
  expect(lookups(() => { roster.native("tag @s add z", () => failed); look(); })).toBe(0);
  for (const command of ["tag @s add z", "tp @s 0 0 0", "gamemode creative @a", "xp 1L @a", "kill @s"]) {
    expect(lookups(() => { roster.native(command, () => done); look(); }), command).toBe(1);
  }
  for (const fields of [{interactionFields: {}}, {tags: []}]) {
    expect(lookups(() => { roster.operation("writeEntityFields", ["x", fields], () => done); look(); })).toBe(1);
  }
  expect(lookups(() => { roster.changing(() => { look(); look(); }); look(); look(); })).toBe(3);
  roster.end();
  expect(lookups(() => { look(); look(); })).toBe(2);
  roster.begin();
  expect(lookups(look)).toBe(1);
});

it("looks an absent entity up again", () => {
  roster.begin();
  expect(roster.byId("x", () => undefined)).toBeUndefined();
  expect(roster.byId("x", () => roster.select()[0])).toBeDefined();
});
