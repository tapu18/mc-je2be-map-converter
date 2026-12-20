import { expect, it } from "vitest";
import { bedrockMotif, paintingBlock, paintingCenter, paintingSize, paintingStructures, templateFacing } from "./painting.ts";

it("puts the center where Java 26.3 does (scenarios/datapack/load-structure-paintings)", () => {
  expect(paintingCenter([11, -57, 9], 0, [2, 1])).toEqual([12, -56.5, 9.03125]);
  expect(paintingCenter([40, -57, 23], 2, [2, 1])).toEqual([40, -56.5, 23.96875]);
  expect(paintingCenter([47, -58, 44], 1, [2, 1])).toEqual([47.96875, -57.5, 45]);
  expect(paintingCenter([15, -57, 9], 0, [1, 2])).toEqual([15.5, -56, 9.03125]);
  // A 1×2 painting moved down by one keeps its base block, as `tp @s ~ ~-1 ~` in Java.
  expect(paintingCenter(paintingBlock([35.5, -56, 23.96875]), 2, [1, 2])).toEqual([35.5, -55, 23.96875]);
});

it("turns a painting first and mirrors it afterwards", () => {
  expect(templateFacing(0, "clockwise_90", "none")).toBe(1);
  expect(templateFacing(0, "180", "none")).toBe(2);
  expect(templateFacing(0, "counterclockwise_90", "front_back")).toBe(1);
  expect(templateFacing(0, "none", "left_right")).toBe(2);
  expect(templateFacing(1, "none", "left_right")).toBe(1);
});

it("names the motifs as Bedrock does and makes a structure for each variant and facing", () => {
  expect([bedrockMotif("minecraft:skull_and_roses"), bedrockMotif("minecraft:prairie_ride"), bedrockMotif("minecraft:aztec2")]).toEqual(["SkullAndRoses", "prairie_ride", "Aztec2"]);
  expect(paintingSize("minecraft:backyard")).toEqual([3, 4]);
  expect(paintingSize("probe:backyard")).toBeUndefined();
  expect(paintingStructures()).toHaveLength(51 * 4);
});
