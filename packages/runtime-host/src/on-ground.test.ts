import type { Entity } from "@minecraft/server";
import { expect, it } from "vitest";
import { forgetOnGround, groundTeleported, holdOnGround, keepOnGround, onGround } from "./on-ground.ts";

let ids = 0;
function fake(typeId: string) {
  const properties = new Map<string, unknown>();
  const entity = {id: String(++ids), typeId, location: {x: 1.5, y: 70, z: -2.5}, isOnGround: true,
    getDynamicProperty: (key: string) => properties.get(key), setDynamicProperty: (key: string, value: unknown) => { properties.set(key, value); }};
  return entity as unknown as Entity & {location: {x: number; y: number; z: number}};
}

it("leaves entities with physics to Bedrock", () => {
  const pig = fake("minecraft:pig");
  expect(onGround(pig)).toBe(true);
  groundTeleported(pig);
  expect(pig.getDynamicProperty("je2be:on_ground")).toBeUndefined();
});

it.each(["je2be:marker", "je2be:interaction", "je2be:item_display"])("keeps the flag of %s until a tp (#1481)", type => {
  const entity = fake(type);
  // Placed by an older pack.
  expect(onGround(entity)).toBe(false);
  holdOnGround(entity, false);
  expect(onGround(entity)).toBe(false);
  keepOnGround(entity, () => { entity.location = {x: 1.5, y: 80, z: -2.5}; });
  expect(onGround(entity)).toBe(false);
  groundTeleported(entity);
  keepOnGround(entity, () => { entity.location = {x: 1.5, y: 90, z: -2.5}; });
  expect(onGround(entity)).toBe(true);
  // After a restart only the property is left.
  forgetOnGround(entity.id);
  expect(onGround(entity)).toBe(true);
});

it("sees a tp that ran without the runtime, but not the rounding of positions", () => {
  const entity = fake("je2be:marker");
  entity.location = {x: 12345.678, y: 70.1, z: 0.3};
  holdOnGround(entity, false);
  entity.location = {x: Math.fround(12345.678), y: Math.fround(70.1), z: Math.fround(0.3)};
  expect(onGround(entity)).toBe(false);
  entity.location = {x: 12345.678, y: 70.2, z: 0.3};
  expect(onGround(entity)).toBe(true);
  keepOnGround(entity, () => { entity.location = {x: 0, y: 70, z: 0}; });
  expect(onGround(entity)).toBe(true);
});
