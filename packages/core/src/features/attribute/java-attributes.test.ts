import { describe, expect, it } from "vitest";
import { JAVA_ATTRIBUTES, JAVA_SPAWN_BASES, javaDefaultAttribute, javaDefaultAttributes } from "./java-attributes.ts";

describe("Java の属性の表", () => {
  it("名前空間の有無を問わず既定値を引き、持たない組み合わせは undefined にする", () => {
    expect(javaDefaultAttribute("minecraft:zombie", "minecraft:max_health")).toBe(20);
    expect(javaDefaultAttribute("player", "movement_speed")).toBe(0.10000000149011612);
    expect(javaDefaultAttribute("zombie", "luck")).toBeUndefined();
    expect(javaDefaultAttribute("minecraft:item", "max_health")).toBeUndefined();
    expect(javaDefaultAttribute("toString", "max_health")).toBeUndefined();
    expect(javaDefaultAttributes("minecraft:item")).toBeUndefined();
    expect(javaDefaultAttributes("armor_stand")).toMatchObject({ max_health: 20, step_height: 0 });
  });

  it("40 属性の値域に、召喚時の基礎値と既定値が収まる", () => {
    expect(Object.keys(JAVA_ATTRIBUTES)).toHaveLength(40);
    const ranges: Record<string, { min: number; max: number }> = JAVA_ATTRIBUTES;
    for (const [type, bases] of Object.entries(JAVA_SPAWN_BASES)) {
      const defaults = javaDefaultAttributes(type)!;
      for (const [name, base] of Object.entries(bases)) {
        expect(defaults).toHaveProperty(name);
        for (const value of [defaults[name]!, base.nbt]) {
          expect(value).toBeGreaterThanOrEqual(ranges[name]!.min);
          expect(value).toBeLessThanOrEqual(ranges[name]!.max);
        }
      }
    }
  });
});
