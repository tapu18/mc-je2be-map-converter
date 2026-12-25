import { beforeEach, expect, it, vi } from "vitest";

type Fake = {id: string; typeId: string; tags: Set<string>; isValid: boolean; dimension: {id: string; isChunkLoaded(): boolean}; location: {x: number; y: number; z: number};
  getTags(): string[]; addTag(tag: string): boolean; removeTag(tag: string): boolean; runCommand(command: string): {successCount: number}};
const fake = vi.hoisted(() => ({entities: [] as unknown[], commands: [] as string[], writes: [] as string[]}));
vi.mock("@minecraft/server", () => {
  const runCommand = (command: string) => { fake.commands.push(command); return {successCount: 1}; };
  return {
    DisplaySlotId: {Sidebar: "Sidebar", List: "List", BelowName: "BelowName"}, ScoreboardIdentityType: {}, GameMode: {}, BlockPermutation: {},
    system: {currentTick: 0},
    world: {
      getDefaultSpawnLocation: () => ({x: 0, y: 0, z: 0}), getPlayers: () => [], getAllPlayers: () => [],
      scoreboard: {getObjectiveAtDisplaySlot: () => undefined, getObjective: () => undefined},
      getEntity: (id: string) => (fake.entities as Fake[]).find(e => e.id === id),
      getDimension: (id: string) => ({id: `minecraft:${id}`, isChunkLoaded: () => true, runCommand, getEntities: ({tags = []}: {tags?: string[]} = {}) =>
        (fake.entities as Fake[]).filter(e => e.dimension.id === `minecraft:${id}` && tags.every(t => e.tags.has(t)))}),
    },
  };
});
import { defaultExecutionContext, executeCommand } from "@je2be/core";
import { selectorParser } from "../../bridge/src/scenario/entity-nbt-selector.ts";
import { NATIVE_FAILED } from "./diagnostics.ts";
import { RuntimeSession } from "./host.ts";

const parse = selectorParser();
const none = {success: false, error: NATIVE_FAILED};
const add = (n: number, typeId: string, ...tags: string[]) => {
  const id = String(-(2 ** 32) + n), own = new Set(tags);
  const write = (change: string, done: boolean) => { fake.writes.push(`${n} ${change}`); return done; };
  const entity: Fake = {id, typeId, tags: own, isValid: true, dimension: {id: "minecraft:overworld", isChunkLoaded: () => true}, location: {x: n, y: 0, z: 0}, getTags: () => [...own],
    addTag: tag => write(`+${tag}`, !own.has(tag) && !!own.add(tag)), removeTag: tag => write(`-${tag}`, own.delete(tag)),
    runCommand: command => { fake.commands.push(command); return {successCount: 1}; }};
  fake.entities.push(entity);
  return entity;
};
let run: (line: string, executor?: string) => unknown;
beforeEach(() => {
  fake.entities.length = 0; fake.commands.length = 0; fake.writes.length = 0;
  add(3, "minecraft:pig", "a"); add(1, "minecraft:cow", "a", "b"); add(2, "minecraft:pig", "a");
  const session = new RuntimeSession(undefined, command => ({command, completion: "synchronous"}));
  session.beginTick();
  run = (line, executor) => executeCommand(session.state, parse(line), undefined, {...defaultExecutionContext(), executor});
});

it("changes only the entities that lack or have the tag, and counts them (#1506)", () => {
  expect(run("tag @e[tag=a] add b")).toEqual({success: true, result: 2});
  expect(fake.writes).toEqual(["2 +b", "3 +b"]);
  // The next lines see the change.
  expect(run("tag @e[tag=b] add c")).toEqual({success: true, result: 3});
  expect(run("tag @e[tag=c,type=pig] remove b")).toEqual({success: true, result: 2});
  expect(run("tag @e[tag=b] remove a")).toEqual({success: true, result: 1});
  expect(fake.commands).toEqual([]);
});

it("fails without a change, and without a target", () => {
  for (const line of ["tag @e[tag=a] add a", "tag @e[tag=a] remove x", "tag @e[tag=x] add a", "tag @s add a", "kill @e[tag=x]", "kill @e[type=sheep]"]) expect(run(line), line).toEqual(none);
  expect(fake.writes).toEqual([]);
  expect(fake.commands).toEqual([]);
});

it("tags the executor, and takes a limited selection in Java's order", () => {
  expect(run("tag @s add me", String(-(2 ** 32) + 3))).toEqual({success: true, result: 1});
  expect(run("tag @e[limit=1] add first")).toEqual({success: true, result: 1});
  // The limit counts an entity that has the tag already, so none is left to change.
  expect(run("tag @e[limit=1] add first")).toEqual(none);
  expect(run("tag @e[tag=!first,limit=1] add first")).toEqual({success: true, result: 1});
  expect(fake.writes).toEqual(["3 +me", "1 +first", "2 +first"]);
});

it("leaves a kill with a target, a tag list and a player name to Bedrock", () => {
  for (const line of ["kill @e[type=pig]", "tag @e[tag=a] list", "tag Steve add a"]) {
    fake.commands.length = 0;
    expect(run(line), line).toMatchObject({success: true});
    expect(fake.commands, line).toEqual([expect.stringContaining(` run ${line}`)]);
  }
  expect(fake.writes).toEqual([]);
});

it("reports a tag that Bedrock rejects", () => {
  (fake.entities[0] as Fake).addTag = () => { throw Error("invalid tag"); };
  expect(run("tag @e[type=pig] add z")).toEqual({success: false, error: "Error: invalid tag"});
});
