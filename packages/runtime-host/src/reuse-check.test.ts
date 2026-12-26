import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Fake = {id: string; typeId: string; tags: string[]; location: {x: number; y: number; z: number}; [key: string]: unknown};
const fake = vi.hoisted(() => ({entities: [] as unknown[], scores: new Map<string, number>()}));
vi.mock("@minecraft/server", () => {
  const participants = () => [...fake.scores.keys()].map(displayName => ({type: "FakePlayer", displayName}));
  const objective = {id: "o", getParticipants: participants, getScore: (who: string | {displayName: string}) => fake.scores.get(typeof who === "string" ? who : who.displayName)};
  return {
    DisplaySlotId: {}, ScoreboardIdentityType: {FakePlayer: "FakePlayer"}, BlockPermutation: {}, GameMode: {}, EquipmentSlot: {}, DyeColor: {}, SignSide: {}, ItemStack: class {}, TextPrimitive: class {},
    system: {currentTick: 1, run: () => {}},
    world: {
      getEntity: (id: string) => (fake.entities as Fake[]).find(e => e.id === id), getPlayers: () => [], getAllPlayers: () => [],
      getDimension: (id: string) => ({id: `minecraft:${id}`, getEntities: ({tags = []}: {tags?: string[]} = {}) => id === "overworld" ? (fake.entities as Fake[]).filter(e => tags.every(tag => e.tags.includes(tag))) : []}),
      scoreboard: {getObjectiveAtDisplaySlot: () => undefined, clearObjectiveAtDisplaySlot: () => undefined, getObjective: () => objective},
    },
  };
});
import { nbt, serializeStorage, type Block } from "@je2be/core/host";
import { BlockReads } from "./block-reads.ts";
import { DecodedNbt } from "./decoded-nbt.ts";
import { EntityRoster } from "./entity-roster.ts";
import { RuntimeSession } from "./host.ts";
import { entityByUuid } from "./java-uuid.ts";
import { probeHooks } from "./probe-hooks.ts";
import { firstDifference, reuseChecker, shown, type ReuseCounts } from "./probe/reuse-compare.ts";
import { runtimeEntity } from "./runtime-entity.ts";

const done = {success: true, result: 1};
let reports: string[], counts: ReuseCounts;
const add = (n: number, ...tags: string[]) => {
  const entity: Fake = {id: String(-(2 ** 32) + n), typeId: "minecraft:pig", tags, location: {x: n, y: 0, z: 0}, isValid: true, dimension: {id: "minecraft:overworld"}, getTags: () => [...entity.tags], getComponent: () => undefined, getDynamicProperty: () => undefined};
  fake.entities.push(entity);
  return entity;
};
beforeEach(() => {
  fake.entities.length = 0; fake.scores.clear(); reports = [];
  const checker = reuseChecker(message => reports.push(message));
  probeHooks.reuse = checker.observer;
  counts = checker.counts;
  checker.observer.started({executing: {function: "a:b", line: 3}} as never);
});
afterEach(() => { delete probeHooks.reuse; });

const roster = () => { const made = new EntityRoster(); made.begin(); return made; };

it("reports a listing that lacks an entity, with the function line and the operation that the reuse survived", () => {
  const listed = roster();
  add(1);
  listed.select(); listed.select();
  expect([reports, counts]).toEqual([[], {hits: {entities: 1}, mismatches: 0}]);
  probeHooks.reuse!.ran("say hello");
  listed.native("say hello", () => { add(2); return done; });
  listed.select(); listed.select();
  expect(counts).toEqual({hits: {entities: 3}, mismatches: 2});
  expect(reports).toHaveLength(1);
  expect(reports[0]).toMatch(/^entities \{\} at function a:b line 3, after say hello: \.1 kept nothing, read again \{/);
});

it("reports a stale answer of the tag index and stale tags", () => {
  const listed = roster(), entity = add(1, "a");
  const tagged = (tag: string) => listed.select({tags: [tag], playersOnly: false});
  listed.select(); tagged("none"); tagged("none 2");
  expect(tagged("a")[0]!.tags).toEqual(["a"]);
  expect(reports).toEqual([]);
  entity.tags.push("b");
  tagged("b");
  expect(reports[0]).toMatch(/^entities \{"tags":\["b"\],"playersOnly":false\} at .*: \.0 kept nothing/);
  listed.select();
  expect(counts.mismatches).toBe(2);
});

it("reports an entity looked up by its ID that has moved, but only for what has been read", () => {
  const listed = roster(), entity = add(1);
  const find = () => runtimeEntity(entity as never, "overworld");
  listed.byId("x", find);
  entity.location = {x: 5, y: 0, z: 0};
  expect(listed.byId("x", find)!.position).toEqual([5, 0, 0]);
  expect(reports).toEqual([]);
  entity.location = {x: 6, y: 0, z: 0};
  expect(listed.byId("x", find)!.position).toEqual([5, 0, 0]);
  expect(reports[0]).toMatch(/^entity x at .*: \.position\.0 kept 5, read again 6$/);
});

it("reports stale block states and stale container data", () => {
  const reads = new BlockReads(), block = (lit: string) => [{kind: "block", id: "minecraft:furnace", states: {lit}, tag: false}] as Block[];
  let lit = "false", cook = 1;
  const read = () => { reads.readStates("overworld", [1, 2, 3], () => block(lit)); reads.readNbt("overworld", [1, 2, 3], true, () => nbt.compound({cook: nbt.int(cook)})); };
  reads.begin(); read(); read();
  expect([reports, counts.hits]).toEqual([[], {"block states": 1, "block nbt": 1}]);
  lit = "true"; cook = 2;
  read();
  expect(reports).toEqual([expect.stringMatching(/^block states .* 1 2 3 at .*: \.0\.states\.lit kept "false", read again "true"$/), expect.stringMatching(/^block nbt .*: \.value\.cook\.value kept 1, read again 2$/)]);
});

it("reports a decoded value that is not what its text says", () => {
  const decoded = new DecodedNbt(), encoded = serializeStorage(nbt.compound({a: nbt.int(1)}));
  decoded.read("e", encoded); decoded.read("e", encoded);
  expect(counts).toEqual({hits: {"decoded nbt": 1}, mismatches: 0});
  // A caller changed the shared value.
  decoded.read("e", encoded).value.set("a", nbt.int(2));
  decoded.read("e", encoded);
  expect(reports).toEqual([expect.stringMatching(/^decoded nbt e at .*: \.value\.a\.value kept 2, read again 1$/)]);
});

it("reports a remembered Java UUID that a search answers differently", () => {
  const uuid = "000005e5-0000-0000-0000-000000000001";
  const holder = (n: number) => {
    const entity = add(n);
    entity.getDynamicProperty = (key: string) => key === "je2be:java_uuid" ? uuid : undefined;
    entity.dimension = {id: "minecraft:overworld", getEntities: () => [entity]};
    return entity;
  };
  const first = holder(1);
  entityByUuid(uuid); entityByUuid(uuid);
  expect([reports, counts]).toEqual([[], {hits: {"java uuid": 1}, mismatches: 0}]);
  // The remembered entity still answers for itself, but the world no longer lists it.
  fake.entities.unshift(holder(2)); fake.entities.pop();
  expect(entityByUuid(uuid)).toBe(first);
  expect(reports).toEqual([expect.stringMatching(/^java uuid 000005e5-\S+ at .*: value kept "-4294967295", read again "-4294967294"$/)]);
});

it("reports a score that Bedrock changed behind the session", () => {
  const session = new RuntimeSession();
  session.state.scores.addObjective("o");
  session.state.scores.set("#x", "o", 1); fake.scores.set("#x", 1);
  session.beginTick(); session.syncScores(); session.syncScores();
  expect([reports, counts.hits]).toEqual([[], {scores: 1}]);
  fake.scores.set("#x", 2);
  session.syncScores();
  expect(reports).toEqual([expect.stringMatching(/^scores o at .*: \.#x kept 1, read again 2$/)]);
  expect(session.state.scores.get("#x", "o")).toBe(1);
});

it("reads nothing again without the observer", () => {
  delete probeHooks.reuse;
  const reads = new BlockReads(), read = vi.fn(() => nbt.compound({}));
  reads.begin(); reads.readNbt("overworld", [0, 0, 0], true, read); reads.readNbt("overworld", [0, 0, 0], true, read);
  expect(read).toHaveBeenCalledTimes(1);
});

it("compares values whatever the order of their members, and reports a failure to read again", () => {
  expect(firstDifference(new Map([["a", 1n], ["b", 2n]]), new Map([["b", 2n], ["a", 1n]]))).toBeUndefined();
  expect(firstDifference({a: [1, 2], b: undefined}, {a: [1, 2]})).toBeUndefined();
  expect(firstDifference(Int32Array.of(1, 2), Int32Array.of(1, 3))).toEqual({path: ".1", kept: 2, again: 3});
  expect(firstDifference([1, 2], [2, 1])).toMatchObject({path: ".0"});
  expect([shown(5n), shown(undefined), shown(new Map([["a", 1]]))]).toEqual(['"5L"', "nothing", '{"a":1}']);
  probeHooks.reuse!.hit("block nbt", "here", 1, () => { throw Error("gone"); });
  expect(reports[0]).toContain("failed: Error: gone");
});
