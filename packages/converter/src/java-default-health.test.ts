import { nbt } from "@je2be/core";
import { describe, expect, it } from "vitest";
import { hasDefaultHealth } from "./java-default-health.ts";

const maxHealth = (base: number, modifiers = false) => nbt.list("compound", [nbt.compound({
  id: nbt.string("minecraft:max_health"), base: nbt.double(base),
  ...(modifiers ? { modifiers: nbt.list("compound", [nbt.compound({ id: nbt.string("x:y"), amount: nbt.double(4), operation: nbt.string("add_value") })]) } : {}),
})]);

describe("既定の Health（#665）", () => {
  it("召喚直後の値（満タン）なら既定とみなす", () => {
    expect(hasDefaultHealth("minecraft:zombie", nbt.compound({ Health: nbt.float(20) }))).toBe(true);
    expect(hasDefaultHealth("minecraft:chicken", nbt.compound({ Health: nbt.float(4) }))).toBe(true);
  });

  it("減った体力・0・表にない種類は既定とみなさない", () => {
    expect(hasDefaultHealth("minecraft:zombie", nbt.compound({ Health: nbt.float(19) }))).toBe(false);
    expect(hasDefaultHealth("minecraft:zombie", nbt.compound({ Health: nbt.float(0) }))).toBe(false);
    expect(hasDefaultHealth("minecraft:slime", nbt.compound({ Health: nbt.float(16) }))).toBe(false);
    expect(hasDefaultHealth("minecraft:zombie", nbt.compound({}))).toBe(false);
  });

  it("保存された max_health の基礎値を表より優先し、修飾子があれば判定しない", () => {
    expect(hasDefaultHealth("minecraft:horse", nbt.compound({ Health: nbt.float(23), attributes: maxHealth(23) }))).toBe(true);
    expect(hasDefaultHealth("minecraft:slime", nbt.compound({ Health: nbt.float(16), attributes: maxHealth(16) }))).toBe(true);
    expect(hasDefaultHealth("minecraft:zombie", nbt.compound({ Health: nbt.float(20), attributes: maxHealth(40) }))).toBe(false);
    expect(hasDefaultHealth("minecraft:zombie", nbt.compound({ Health: nbt.float(24), attributes: maxHealth(20, true) }))).toBe(false);
    // 旧版の書き方
    expect(hasDefaultHealth("minecraft:zombie", nbt.compound({ Health: nbt.float(30), Attributes: nbt.list("compound", [nbt.compound({ Name: nbt.string("generic.max_health"), Base: nbt.double(30) })]) }))).toBe(true);
  });

  it("Java は最大体力より大きい保存値を読み込み時に抑えるので、満タンとみなす", () => {
    expect(hasDefaultHealth("minecraft:horse", nbt.compound({ Health: nbt.float(53), attributes: maxHealth(22.5) }))).toBe(true);
  });
});
