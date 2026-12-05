import { expect, it, vi } from "vitest";
import { defaultExecutionContext, selectEntities, type ExecutionHost, type RuntimeEntity } from "./context.ts";

it("selects the live executor without enumerating candidates and applies the same filters", () => {
  const context = {...defaultExecutionContext(), executor: "executor"};
  let executor: RuntimeEntity | undefined = {
    id: "executor", type: "minecraft:armor_stand", tags: ["before"], position: [2, 0, 0], rotation: [0, 0],
    dimension: "minecraft:the_nether", eyeHeight: 1, boundingBox: {min: [1.9, 0, 0], max: [2.1, 1, 0.2]},
  };
  const host: ExecutionHost = {
    entities: vi.fn(() => []),
    entityById: vi.fn(id => id === context.executor ? executor : undefined),
    readBlock: () => undefined,
  };
  const self: Parameters<typeof selectEntities>[2] = {kind: "selector", selector: {variable: "s", arguments: []}};
  const filtered: Parameters<typeof selectEntities>[2] = {kind: "selector", selector: {variable: "s", arguments: [
    {key: "tag", value: {kind: "string", value: "before"}, negated: false},
    {key: "distance", value: {kind: "range", range: {max: 2}}, negated: false},
    {key: "dx", value: {kind: "number", value: 1}, negated: false},
  ]}};
  expect(selectEntities(host, context, filtered)).toEqual([executor]);
  expect(selectEntities(host, context, self, undefined, undefined, true)).toEqual([]);
  executor = {...executor, tags: ["after"]};
  expect(selectEntities(host, context, filtered)).toEqual([]);
  expect(selectEntities(host, context, self)).toEqual([executor]);
  executor = undefined;
  expect(selectEntities(host, context, self)).toEqual([]);
  expect(host.entities).not.toHaveBeenCalled();
  const lookup = vi.mocked(host.entityById!);
  lookup.mockClear();
  expect(selectEntities(host, defaultExecutionContext(), self)).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
});

it("keeps the enumeration fallback for hosts without a direct lookup", () => {
  const executor: RuntimeEntity = {
    id: "executor", type: "minecraft:player", tags: [], position: [0, 0, 0], rotation: [0, 0],
    dimension: "minecraft:overworld", eyeHeight: 1.62,
  };
  const host: ExecutionHost = {entities: () => [{...executor, id: "other"}, executor], readBlock: () => undefined};
  expect(selectEntities(host, {...defaultExecutionContext(), executor: executor.id},
    {kind: "selector", selector: {variable: "s", arguments: []}}, undefined, undefined, true)).toEqual([executor]);
});

it("reads only the candidate attributes that the selector arguments use", () => {
  const reads: string[] = [];
  const candidate = (id: string, tags: string[]): RuntimeEntity => {
    const values: RuntimeEntity = {id, type: "minecraft:armor_stand", tags, position: [0, 0, 0], rotation: [0, 0],
      dimension: "minecraft:overworld", eyeHeight: 1, boundingBox: {min: [0, 0, 0], max: [1, 1, 1]}};
    return Object.defineProperties({}, Object.fromEntries(Object.keys(values).map(key => [key, {enumerable: true,
      get: () => { reads.push(`${id}.${key}`); return values[key as keyof RuntimeEntity]; }}]))) as RuntimeEntity;
  };
  const entities = [candidate("a", ["m"]), candidate("b", []), candidate("c", ["m"])];
  const byId = new Map(["a", "b", "c"].map((id, i) => [id, entities[i]!]));
  const host: ExecutionHost = {entities: () => entities, entityById: id => byId.get(id), readBlock: () => undefined};
  const tagged: Parameters<typeof selectEntities>[2] = {kind: "selector", selector: {variable: "e", arguments: [
    {key: "tag", value: {kind: "string", value: "m"}, negated: false},
  ]}};
  const found = selectEntities(host, defaultExecutionContext(), tagged) as RuntimeEntity[];
  expect(reads).toEqual(["a.tags", "b.tags", "c.tags"]);
  expect(found.map(entity => entity.id)).toEqual(["a", "c"]);
  reads.length = 0;
  const self: Parameters<typeof selectEntities>[2] = {kind: "selector", selector: {variable: "s", arguments: []}};
  const [selected] = selectEntities(host, {...defaultExecutionContext(), executor: "b"}, self) as RuntimeEntity[];
  expect(selected).toBe(entities[1]);
  expect(reads).toEqual([]);
});
