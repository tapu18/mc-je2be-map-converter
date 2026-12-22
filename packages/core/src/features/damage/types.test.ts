import { expect, it } from "vitest";
import { damageType, damageTypeIds, scaleDamage } from "./types.ts";

it("covers Java 26.3's damage types with causes that scripts may use", () => {
  expect(damageTypeIds).toHaveLength(51);
  // BDS refuses these from applyDamage (poc/damage).
  for (const id of damageTypeIds) expect(["suffocation", "projectile"], id).not.toContain(damageType(id)!.cause);
  expect(damageType("magic")).toBe(damageType("minecraft:magic"));
  expect(damageType("my:magic")).toBeUndefined();
  expect(damageType("toString")).toBeUndefined();
});

it("scales damage to players like Java (#962)", () => {
  expect((["peaceful", "easy", "normal", "hard"] as const).map(level => scaleDamage(6, level))).toEqual([0, 4, 6, 9]);
  expect(scaleDamage(1, "easy")).toBe(1);
});
