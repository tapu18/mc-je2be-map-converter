import { expect, it } from "vitest";
import { itemListsBecomeArrays } from "./version.ts";

it("knows the versions whose items turn number lists into arrays", () => {
  // 1.20.4, 1.20.5, 1.21.4 and 1.21.5 (scenarios/convert/item-number-lists-*, datapack/nbt-mixed-lists).
  expect([undefined, 3700, 3837, 4189, 4325].map(itemListsBecomeArrays)).toEqual([false, false, true, true, false]);
});
