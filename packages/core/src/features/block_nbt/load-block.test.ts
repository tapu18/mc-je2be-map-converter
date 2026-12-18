import { expect, it } from "vitest";
import { nbt } from "../../nbt/nbt.ts";
import { bedrockTemplate, templateMirror, templateRotation } from "./load-block.ts";

it("keeps the defaults for unknown rotations and mirrors", () => {
  expect([templateRotation(nbt.string("CLOCKWISE_180")), templateRotation(nbt.string("BAD")), templateRotation(undefined)]).toEqual(["180", "none", "none"]);
  expect([templateMirror(nbt.string("LEFT_RIGHT")), templateMirror(nbt.string("BAD"))]).toEqual(["left_right", "none"]);
});

it("moves Java's origin to the minimum corner that Bedrock uses", () => {
  const at = (rotation: Parameters<typeof bedrockTemplate>[1], mirror: Parameters<typeof bedrockTemplate>[2] = "none") => {
    const {dx, dz} = bedrockTemplate([3, 1, 2], rotation, mirror);
    return [dx, dz];
  };
  expect([at("none"), at("clockwise_90"), at("180"), at("counterclockwise_90")]).toEqual([[0, 0], [-1, 0], [-2, -1], [0, -2]]);
  expect([at("none", "front_back"), at("clockwise_90", "left_right")]).toEqual([[-2, 0], [0, 0]]);
});
