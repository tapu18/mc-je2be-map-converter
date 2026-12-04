import { expect, it } from "vitest";
import { defaultExecutionContext, entityTarget, selectEntities, type ExecutionHost, type RuntimeEntity } from "./context.ts";

it("reports missing collision bounds only for eligible candidates and applies distance/sort/limit after volume filtering", () => {
  const target = entityTarget({kind: "selector", selector: {variable: "e", arguments: [
    {negated: false, key: "dx", value: {kind: "number", value: 2}},
    {negated: false, key: "distance", value: {kind: "range", range: {max: 2}}},
    {negated: false, key: "sort", value: {kind: "string", value: "furthest"}},
    {negated: false, key: "limit", value: {kind: "number", value: 1}},
  ]}})!;
  const entity = (id: string, x: number): RuntimeEntity => ({id, type: "minecraft:marker", tags: [],
    position: [x, 0.5, 0.5], rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 0,
    boundingBox: {min: [x, 0.5, 0.5], max: [x, 0.5, 0.5]}});
  const near = entity("near", 0.5), far = entity("far", 1.5), outside = entity("outside", 3);
  const remote = {...entity("remote", 0.5), dimension: "minecraft:the_nether"};
  delete remote.boundingBox;
  const host: ExecutionHost = {entities: () => [outside, near, far, remote], readBlock: () => undefined};
  expect(selectEntities(host, defaultExecutionContext(), target)).toEqual([far]);
  delete near.boundingBox;
  expect(selectEntities(host, defaultExecutionContext(), target)).toEqual({success: false, error: "entity collision bounds unavailable"});
});
