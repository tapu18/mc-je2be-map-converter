import { beforeEach, expect, it, vi } from "vitest";

type Fake = {id: string; typeId: string; tags: string[]; getTags(): string[]; dimension: {id: string}};
const fake = vi.hoisted(() => ({entities: [] as unknown[], queries: 0}));
vi.mock("@minecraft/server", () => ({
  GameMode: {},
  world: {
    getDimension: (id: string) => ({id: `minecraft:${id}`, getEntities: ({tags = [], type}: {tags?: string[]; type?: string} = {}) => {
      fake.queries++;
      return (fake.entities as Fake[]).filter(e => e.dimension.id === `minecraft:${id}` && tags.every(t => e.tags.includes(t)) && (!type || e.typeId === type));
    }}),
  },
}));
import { NATIVE_FAILED } from "./diagnostics.ts";
import { EntityRoster } from "./entity-roster.ts";

const add = (n: number, typeId: string, ...tags: string[]) => {
  const entity: Fake = {id: String(-(2 ** 32) + n), typeId, tags, getTags: () => [...entity.tags], dimension: {id: "minecraft:overworld"}};
  fake.entities.push(entity);
  return entity;
};
const done = {success: true, result: 1}, failed = {success: false, error: NATIVE_FAILED};
const tagged = (tag: string) => ({tags: [tag], playersOnly: false});
/** The enumerations that a selection needed: one query in each of the three dimensions. */
const enumerations = (run: () => unknown) => { const before = fake.queries; run(); return (fake.queries - before) / 3; };
let roster: EntityRoster;
beforeEach(() => {
  fake.entities.length = 0; fake.queries = 0;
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

it("reads attributes again for each selection from a kept listing", () => {
  roster.begin();
  const first = roster.select()[0]!;
  expect(first.tags).toEqual(["a", "b"]);
  (fake.entities[1] as Fake).tags.push("c");
  expect(roster.select()[0]!.tags).toEqual(["a", "b", "c"]);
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
  "kill @e", "summon pig", "tp @s 0 0 0", "setblock 0 0 0 air destroy", "gamerule keepinventory true", "function x", "tag @e[name=\" run say \"] add a",
  'execute as @e[name=" run say "] run kill @s', 'execute as @e[name="x run say y"] run kill @s', "say a\nkill @e", "tag @s add z\nkill @e", "execute as @e run say x run kill @e",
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
    expect(enumerations(() => { roster.native(command, () => done); all(); })).toBe(1);
    expect(enumerations(() => { roster.native(command, () => failed); all(); })).toBe(0);
    expect(enumerations(() => { roster.native(command, () => ({success: false, error: "other"})); all(); })).toBe(1);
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
